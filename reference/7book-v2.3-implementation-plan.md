# 7book v2.3 — Account-wide place matching and prototype fidelity

**Implementation plan · 21 December 2026 · Incremental to v2, v2.1 and v2.2**

> I can give 7book my Calendar today, my photos next week and my Timeline later. It uses the clues together for every photo I own, even if I have already made several books. I never have to attach the same export to each book.

## 1. Two required outcomes

**Recreate the experience in the walkthrough.** Open `7book-v2.2-walkthrough.html` before implementation. Apply its visual hierarchy, navigation, layout, copy and interactions across the full customer app, including work already delivered under v2.2. Complete the design work in §§2.4–2.6 and prove it with V01–V10 in §§8.3–8.4. The v2.3 account rules below supersede the walkthrough’s book-only Takeout example.

**Import once, use across my library.** Make **Use across my library** the primary action when the owner imports place details. One affirmative action authorises the selected sources for the owner’s existing and future photos and books. An import can succeed with **zero photos, zero books and zero credits**. After approval, matching and draft updates run automatically, even after the tab closes.

Every eligible photo is in scope, including photos outside books, photos with GPS, photos without GPS, unused alternatives and photos with a previous automatic match. Only photos whose evidence could change need another lookup. Only a sufficiently supported result can change an assignment. This distinction prevents both missed matches and unnecessary reprocessing.

| Starting point | What happens |
|---|---|
| No books or photos yet | Save the authorised details to the account. Apply them when photos arrive, with no new prompt for that source. |
| Photos already uploaded | Find relevant photos across the owner’s whole library, including unplaced and previously auto-placed ones. Refresh every affected editable book. |
| Photos added later from any supported source | Match against all active, applicable details as part of ordinary processing, regardless of the upload method or book. |
| Existing photo added to another book | Use the current library result immediately and check any different book-specific evidence. No second photo assessment. |
| Another export arrives | Combine compatible clues from separate files and products. Correct earlier evidence without multiplying its weight. |
| Owner removes a source | Stop using it immediately. Recompute dependent automatic results using what remains, including the photo itself. Preserve manual decisions and finished files. |

**One concrete outcome.** A customer has two books and a third set of photos still in All photos. They add a Calendar file through one book. They choose **Use across my library** once. Weeks later a Timeline upload and an existing shopfront photo together identify the right bakery. Both affected drafts and the previously unused photos update. A manual correction in one book stays put. A new book made from those photos uses the current matches. An earlier PDF still opens exactly as exported.

### 1.1 What changes in the earlier plans

| Existing contract | v2.3 decision |
|---|---|
| v2 §§4–6, placement, memory membership and incremental work | Retain the owner-level placement, book overrides, single writer and place-day projection. Wire every relevant source and asset event into that path. |
| v2.1 §§1.2, 3.1, 5.2, default destination and upload surfaces | Supersede the default batch/book restriction. Add an independent account import and owner source management. Retain narrower consent where granted. Extend 21-02 and 21-06. |
| v2.1 §§2–4, imports and combined evidence | Reuse supported parsers, recurrence handling, matching, abstention, provenance and storage. Add owner-wide discovery and both directions of lookup. |
| v2.2 §§4.2 and 9, 22-03 and T13 | Replace the book-only example with the consent and receipt below. Extend T13 with the cross-book tests in §8. Keep T17–T19 for collages, sizes, libraries and reports. |
| v2.2 walkthrough, earlier Codex prompt, shell examples and project UX guidance | The supplied HTML is mandatory for visual and interaction design. Supersede any earlier instruction that makes it optional. The demonstrated header replaces the side-rail example. Retain real production behaviour and follow §2.4 for conflicts. |

This is a product and engineering specification. The available code snapshot is 7book 0.6.20. Inspect the current checkout and progress records first. Prior plans describe intended interfaces, some of which may still be in development. Preserve in-flight work. Do not restart previous releases, convert legacy books en masse, add trips, build a second resolver or restore live Calendar access.

## 2. Customer experience

### 2.1 One owner action

Use the existing source chooser and receipt. **All photos → Add place details** works in an empty library, through **Add photos → Google Takeout** and from the library’s upload history. A book owner can start in **Photos → Add photos** or **Activity → Add place details**. An account management link lives under **Privacy and data → Place details**. Each entry opens the same owner flow and returns to its origin. No new top-level tab or compulsory onboarding.

1. **Choose files.** Accept supported standalone exports, context-only ZIPs, split Takeout archives and mixed archives. Show recognised sources and useful coverage. Keep unrelated products out. Never ask for a book to receive account context.
2. **Confirm once.** For a new source or new data, use one compact consent sheet. State exactly what the action authorises. Keep sensitive Maps activity separate and off. The owner can exclude an unwanted detected product before committing. Never ask them to rank sources or choose a matching strategy. No resubmission or permission prompt on subsequent photo uploads or new books.
3. **Continue.** Start when the server has durable input and consent. Clearly say when the customer can leave. Keep progress in Activity. Resume automatically after a safe handoff. Opening a draft or reloading the browser must never be necessary to finish.
4. **See the result.** Return to the original screen. Show one unobtrusive result when there is a meaningful change. The book remains usable without reviewing every match.

**Example consent sheet** — illustrative source names and dates

> **Use these details to find places?**
>
> Calendar and Timeline · January–June 2026
>
> Help place photos in your library and in books you own, now and in future. People with book access may see the resulting place names. Your files stay private.
>
> **Use across my library**  
> This book only · Cancel

Use **This book only** when there is an eligible named book. Name the book on that action if the destination could be unclear. In All photos omit the book choice. Existing restricted batch imports keep their original scope. Permit an intentional narrow import from the applicable batch. Never interpret opening, dropping, inspecting, closing or retrying a file as consent.

For mixed archives, make the photo destination independent of the context permission. **Photos only** skips the new details. The existing authorised account sources continue to apply. In the dedicated **Add place details** path, ignore bundled media by default and say **Photos won’t be added**. A photo upload still requires the ordinary approval for new processing. A user can add details without purchasing photo processing. If a combined flow offers both together, show the separate consequences before confirmation and record the two decisions independently. A cancelled, unconfirmed flow activates neither.

### 2.2 Feedback and navigation

| Customer intent and entry | Result and return | Proof |
|---|---|---|
| “I only have my Calendar.” Empty All photos | **Add place details** → choose file → confirm → **Calendar saved. We’ll use it when you add photos.** Stay in the empty library. | A01 |
| “Can you fix my book?” Book Activity | Import → return to the same photo or spread → **Updating places** → **See changes**. Back restores the selected frame, zoom and scroll where valid. | A02, A08 |
| “What changed?” Owner Activity or import receipt | One summary, then changed photos grouped by book and a separate view of unused photos. Open the exact photo, place, memory or printed frame. Back restores filters. No review queue. | A02, A10 |
| “Did I pay again?” Reports | A receipt linked to the source with **0 credits** for context. A mixed upload separately links the genuine photo cost. Preserve date filters on return. | A06 |
| “What can 7book use?” Privacy and data or upload details | Show source, scope, actual coverage, import date, state and permitted actions. **Add newer export**, **Use across my library** for a restricted source, or **Remove**. Return to the same list. | A04, A09 |
| “I want to correct one photo.” All photos or a book | Use the existing scope-aware place command. Show whether the change is for this book or the library. Keep Undo and Resume automatic placement. | A03 |

Example owner receipt — **12 photos placed · 3 photos moved · 4 books updated**. Count distinct asset IDs once per outcome. Count affected drafts separately. A photo can have different outcomes in different books, so keep book-only differences in their own breakdown. Distinguish newly placed, changed, now unplaced and unchanged. Show actual completed outcomes, never the size of the candidate set as the success count. Hide zero rows. If no result changed, show **Details saved. No places changed yet.** Never imply that a missing year or settings-only Timeline file provides coverage.

Show the owner the consequences of removing a source using a fresh affected-count estimate, including any remaining limited grants. Confirm once. Acknowledge revocation immediately and show progress separately. Allow re-import with fresh consent. Keep the operation reversible through new input without retaining deleted content for Undo.

### 2.3 Limits and recovery

Preserve the v2.2 modern retro controls, compact copy, stable navigation, keyboard and touch access, accessible status announcements and reduced motion. Use an accessible file picker alongside drop. Keep account actions off collaborator screens. Retain the under-ten-minute active-effort goal. A normal photo-only journey gains zero required steps. No automation settings, per-book checkboxes or new review queue.

- **No matching dates** — Save valid evidence for later. Never discard it because the current library is empty or older.
- **Timeline contains settings only** — Explain **No visits found in this file**. Offer the supported phone export path. Other recognised products can still succeed.
- **Duplicate** — Show **Already added** for the same content and grant. Reuse the existing receipt. A new scope always needs consent.
- **Partially supported** — List what succeeded and what was skipped. Preserve the last valid active version if its replacement fails. A missing split part cannot silently retire older data.
- **Interrupted or offline** — Keep the last consistent draft. Resume durable work after reconnect. Show **Retry** only when automatic recovery is exhausted. Never show a completed total while a book update is still pending.


### 2.4 The walkthrough is the design reference

**Open `7book-v2.2-walkthrough.html` in a browser before changing the UI.** This exact walkthrough is the required reference for how 7book looks, responds and feels. It is included beside this plan in the handoff. Use the copy with SHA-256 `edcf3c5d6c284537fa490d083c8bb1cca3025659b0f73d33f4bbb036b56e2696`. Preserve it unchanged, outside the production bundle. Record its identity in the verification report.

The scope covers the **whole customer journey**. Inspect existing v2.2 screens even if their functional tickets passed. Reuse what matches, correct what differs and finish incomplete connections. A technically complete feature still fails if its placement, clutter, visual hierarchy or interaction makes the task materially different. Do the comparison at the start and during each implementation pass.

**Resolve conflicts in this order**

1. Retain real authorisation, privacy, accessibility, pricing, truthful status, editorial intent, working features and print integrity. Repair prototype defects. Never copy demo-only restrictions, timing, checkout shortcuts, sample balances, Reset, the local file cap, simulated matching, simplified renderer or in-memory persistence. Test assets stay confined to authorised fixtures.
2. Apply the v2.3 scope and behaviour in §§1–6. In particular, the walkthrough’s book-only consent is superseded by the owner flow in §2.1. Keep the same visual treatment for its replacement. Preserve v2.2 production capabilities and the ordinary no-edit journey.
3. For demonstrated design and interactions, follow the walkthrough ahead of legacy application styling, the earlier optional-reference wording and conflicting layout examples in v2.2. Retain real domain services and routes. Adapt shared components to the intended result. A convenient existing component or a passing older screenshot alone cannot justify a visible mismatch.
4. For new or more complex states, use the closest demonstrated pattern, document the reference and test the round trip. Apply the repository UX standards for requirements the prototype does not demonstrate. Preserve its verification and approval process.

**First walkthrough.** As a first-time owner, try nine sample photos, accept the example quote and reach the proof without editing. Export once. Then select the bicycle on page 2, open its photo, follow Brighton Beach to Sunday and go Back to the same frame. Swap, undo, crop, resize and compare the earlier download. Follow an upload from Reports to All photos, reuse a photo across books and trace a dated visit through Your places. Repeat representative tasks on a phone. Exercise the Takeout example with and without details. Record the steps, labels, resting states, feedback and return behaviour. Run the same tasks against the real application with equivalent isolated data.

### 2.5 What must look and behave alike

Use the rendered walkthrough to resolve details. The measurements below are comparison points from the supplied file. Map them to shared production tokens and responsive components. Check the result after fonts and images load. Do not force every viewport into one screenshot’s dimensions.

| Element | Design to preserve | Check in the real app |
|---|---|---|
| Account navigation | Full-width plum header, 7book at the left, **My books · All photos · Your places · Reports** in that order. Compact contextual actions at the right. At 800 CSS px and below the destinations occupy a second row. | Replace the earlier persistent desktop side rail and menu-only mobile example on these customer screens. Keep profile, help, billing, sharing and other authorised tools reachable through the appropriate existing account or contextual controls. No duplicate global navigation. |
| Visual hierarchy | Warm paper `#fff8ee`, plum `#272238`, coral `#ff795f`, butter `#f7d66b`, restrained accents and dark offset shadows. Content normally uses 93% width up to 1180 px. Keep breathing room around the photographs. | Compare primary action emphasis, surfaces, spacing, borders, radii and shadows. Use one clear title and one strongest action per task. Remove redundant explanations, technical labels and ornamental panels. |
| Type and controls | Compact bold display headings, DM Sans body and controls, short labels, outlined tactile buttons with a 3 px offset and roughly 44 px minimum targets. The reference declares Titan One with fallback and embeds DM Sans and Fraunces for the sample. | Inspect the typeface actually rendered, line breaks, weight, tracking and scale. Preserve approved brand assets and legibility. Match the visual proportions without depending on an uninstalled local font. Test long titles, keyboard focus, zoom and safe touch alternatives. |
| Intake and feedback | Image-led landing with a clear start, narrow focused upload and approval surfaces around 610 px wide, brief progress and a direct handoff to the book. | Reproduce the relative size and placement of artwork, heading, action and receipt. Replace the demo start with real **Add photos**. Keep returning users’ books and useful resume state. No forced sample, wizard or technical setup. |
| Library and book views | Photos first, legible groups, compact filters, separate preview, selection and page targets. A sticky selection bar shows scope and action. Book title, **Photos · Memories · Book** tabs and export remain distinct from account navigation. | Keep the reference density, visible selection feedback and stable tile positions. Match the two-column compact phone gallery where demonstrated. Preserve large-library performance, range selection, precise counts, map and alternate views. |
| Proof and editing | Pager and **Size & layout** above a dominant spread. At 760 CSS px and below show the active page. Outline the selected frame in coral. Follow the proof with the collage thumbnails, contextual action tray and page strip. | Preserve page proportions, relative scale and order. Make each frame independently selectable by image, thumbnail and keyboard. Keep crop, swap, switch positions and Undo near the selection. Compare single pages, cover and collages across square, portrait and landscape. |
| Interaction and motion | The visible object responds where the customer acted. Feedback is brief, controls stay stable and Back restores the task. | Record open, focus, selection, edit, cancel, undo, reflow and completion. Preserve useful production transitions such as page turns and drag displacement where the sample is simplified. Respect reduced motion and interrupted gestures. |

### 2.6 Extend the same experience to every feature

At 23-00 build a route and feature register covering each customer-visible capability, including those completed before v2.3. For every entry record role, intent, entry control, reference screen or nearest pattern, current mismatch, implementation location, real state and return path. Include a verification ID and evidence. Keep advanced functionality discoverable without permanently adding its controls to the primary flow.

| Production state | Pattern to extend | Expected result |
|---|---|---|
| Add details before any book, mixed upload or later import | Upload receipt and compact consent sheet | Sources, coverage and consequences are visible. **Use across my library** stands out. Scope and privacy remain clear even on the smallest phone. |
| Background updates, promotion and revocation | Activity, upload receipt and bounded confirmation | Refresh only the affected content. Preserve an active edit. **See changes** opens the correct revision and returns to the same source or page. |
| Large galleries, search, maps, favourites, shared or archived books | All photos, Your places and My books | Keep the same hierarchy, selection, labels and return behaviour under real volume and permissions. Preserve usable empty, loading, error, denied and offline states. |
| Print warnings, long captions, edited memories and collaboration | Exact frame, photo detail, memory and contextual tray | Put the action beside the affected item. Never hide a print consequence or expand access to reduce text. Preserve authorship and intentional edits. |
| Settings, billing, privacy, sharing, account recovery and help | Account navigation, focused receipt, result and confirmation patterns | Keep established functions and role boundaries. Match the spacing, type, language and feedback of the main journey. Use real provider or security flows where required. |

Update applicable project guidance and affected UX examples in the implementation checkout. Record the prototype rule, the navigation decision, the closest-pattern method and the evidence required by §8.3. Preserve unrelated guidance, later improvements and the repository’s review requirements. Apply the rule to subsequent features so the experience stays consistent.

## 3. Ownership, scope and consent

### 3.1 Authorisation matrix

The account holder owns the source. Evaluate permissions on the server at inspection, activation, lookup, commit, rendering and read time. Verify the authenticated owner of both the asset and the target book. A file hash, a shared photo or a book invitation does not confer permission.

| Situation | Use the account source? | Permitted effect |
|---|---|---|
| Owner’s ready library photo, attached or unattached | Yes | Resolve at library scope. Include alternatives and hidden gallery results. Keep membership exclusions intact. |
| Any active v2+ draft owned by that person, including a shared draft | Yes, for eligible owner photos | Apply applicable placement results. Only permitted public venue labels reach other readers. Never expose the source. |
| Owner-specific book or batch grant | Only inside its original authorised destination | Compute a scoped automatic result. Never write it up into the library or across to a sibling book. |
| Book owned by someone else, received photo, or external contributor’s asset | No implied permission | Preserve the existing sharing rights. Do not join another person’s evidence to this content through a copied ID or an access grant. |
| Same bytes independently imported by separate owners | Independently, per owner | Separate observations, decisions, receipts and caches. No cross-owner correlation or deduplication of private data. |
| Archived book | Apply the library change now | Record a catch-up requirement. Reconcile the draft on restore before allowing a fresh export. Do not unarchive it. |
| Unconverted legacy book | Resolve eligible library assets | Keep legacy pages on their existing contract. Use current evidence when a v2 draft is created or converted. No silent conversion. |
| Frozen export or sent copy | No rewrite | Preserve the exact prior revision, bytes and access rules. An owner can explicitly export an updated draft. |

A project may contain photographs from multiple cameras. Ownership permits the lookup. It does not establish that a particular photographer travelled with the owner’s phone. Apply v2.1 device, time, proximity and contradiction checks. Never force every picture at the same time into one visit.

For a shared book, distinguish the public result from the private evidence. A permitted public venue can appear in the book under existing display rules. Private labels, home locations, personal tracks, event contents and aliases do not become shared by inference. Keep restricted results in the owner view. If no safe public representation exists, follow existing private-place rules and show the owner what can print. Test both sharing an existing draft and editing a draft that is already shared. Re-evaluate audience changes before publication.

### 3.2 Migration and permission changes

- Keep historical book, batch and owner grants exactly as recorded. Honour a prior library grant only to the extent its recorded consent already covers the intended use. If the evidence of consent is missing or ambiguous, retain the narrowest proven scope and invite the owner to broaden it once in source details. Never promote on login, duplicate import, deployment or account upgrade.
- **Use across my library** adds an explicit owner grant. Reuse retained, valid observations only if the original terms permit that use. Otherwise ask for the source file once. Explain any earlier book grant that would survive removal of the broader one. An identical observation covered by both counts once.
- A newer export must not modify another scope’s effective snapshot without permission. Track the versions allowed by each grant. A correction imported for one book stays there. Resolve conflicting versions deterministically within each authorised view. Preserve a still-current grant on other books.
- **Remove from my library** revokes that grant and lists any remaining restricted uses. **Remove everywhere** revokes all grants for that logical source with explicit confirmation. Independent sources stay active. Do not retain an old copy through a duplicate, a derived feature, a pending job or a cache.
- Delete unreachable personal facts and derived private data under existing deletion rules. Purge staged raw files on cancellation, failure expiry or completion. Invalidate queued grants on account deletion, project deletion, lost access or ownership change. Never transfer evidence with a book.

## 4. Data and integration design

### 4.1 Inspect first

These are inspection points from the supplied snapshot. Names below are relative to the repository root. Trace the current equivalents and reuse any v2 or v2.1 implementation before adding code.

| Area | Evidence in 0.6.20 | Required v2.3 change |
|---|---|---|
| Upload | `packages/domain/photo-ingestion.ts` creates project-linked imports. Preflight can exclude an archive with zero photo hashes, send an archive failure and clear staging. `photo-archive.ts` primarily classifies photos and sidecars. | Route recognised context to an owner import before the photo-hash failure branch. Share validation and file inspection. Context-only success needs no book, dummy photo, assessment or artificial photo batch. |
| Library | `packages/domain/account-gallery.ts` has a hidden library-import project. The gallery and `library.ts` use filtered or limited reads. | Discover work from indexed owner assets and authorised membership records. Never enumerate the visible gallery or require any project. Hook readiness, existing-asset reuse, late metadata and attachment independently. |
| Cost | The gallery reassess operation calls `reassessPhotos` in `photo-analysis.ts`. Photo analysis includes assessment accounting. | Run the place resolver using authorised stored evidence. Never enqueue paid photo reassessment for context. Test the ledger, credit balance, job types and approval state. |
| Access and evidence | `photo-access.ts` handles received photos. `personal-places.ts` reads library metadata, project overrides and memories. | Check actual ownership and provenance. No feedback from a restricted book label, previous guess, generated text or another person’s asset into global candidate discovery. |
| Customer surfaces | `apps/web/app/photos/page.tsx`, `UploadManager.tsx`, `UploadBatchProgress.tsx`, `projects/[id]/BookPhotos.tsx`, `ActivityList.tsx`, `privacy` and `reports` | Share chooser, consent, owner receipt and commands. Remove stale book-only text and destination validation only where this release supersedes it. |
| Background work | v2 proposes `resolve_places` and a shared placement command. v2.1 proposes scoped observations and dependencies. | Extend the current task, outbox, leases, retry, cancellation, fairness, reporting and consistency checks. Reuse PostgreSQL and existing workers. No parallel queue. |

### 4.2 Import and storage contract

Use the existing v2.1 adapters for Calendar ICS, supported Timeline records and standalone phone files, reservations, Saved, Maps (your places), My Maps and permitted Maps labels. Keep Maps-only activity separately opt-in. Recognise products by path and content. Skip unrelated mail, documents, images, attachments and unsupported products. Do not expand the product list or introduce live Google synchronisation. A newer file is needed to see changes made at Google after export. A future upload of an old photograph can match a historical event. A photograph taken after the export has only the recorded coverage and valid recurrence facts to draw on. Never infer missing Google activity.

Retain path, checksum, expansion, entry count, nested archive, parser, resource and abuse protections. Validate before activation. Bound staging outside the billable photo path. Protect private fields from logs, dead-letter payloads, analytics, prompts, remote lookups and shared caches. Use local joins and already authorised evidence first. Do not forward personal archive contents to a provider. If available evidence is insufficient, abstain. Do not purchase more analysis.

Extend existing records only as necessary. Keep receipt, permission, evidence and book state distinct.

| Concept | Required facts and invariants |
|---|---|
| Import receipt | Authenticated owner, stable request ID, inspected products, file or part fingerprints, state, coverage, accepted/skipped counts, actual charges, safe-to-leave state, result and retry identity. A book link is optional. |
| Logical source and revision | Owner, product, origin such as calendar or track, parser version, immutable revision, coverage and validation outcome. Distinguish the originating calendar/device from the enclosing ZIP. Keep split parts, partial updates and cancellations identifiable. |
| Consent grant | Owner, source and allowed revision set, scope kind, optional destination, permitted fields, consent wording/version, confirmed time, revocation time and monotonic permission revision. Enforce legal combinations and ownership with constraints. |
| Observation and dependency | Minimal v2.1 facts, stable scoped record key, effective revision, event/stop bounds, time precision, location or venue terms when present, lineage and status. Retain reverse references for affected decisions and unresolved groups. Deduplicate replicated facts across grants. |
| Capture and book indexes | Search owner assets by usable time range, local day, device, geographic cell, normalised terms and existing variant links. Index differing book-specific dates, offsets and anchors. Index active asset-to-project membership in both directions. |
| Work and publication | Track requested and applied versions per affected scope/window, current lease and dependency fingerprint, plus the revision each affected project must incorporate before publishing a new proof. Persist outbox work transactionally. |

A unique request key makes retries safe. A matching file digest detects a repeated delivery. A stable source record key distinguishes a correction from another event. These solve different problems. Never use upload time alone as the version of an event. Respect Calendar occurrence identity, recurrence exceptions, sequence and cancellations. Keep enough permitted recurrence information to expand for photos added later. Apply date and device uncertainty. Untimed hints remain searchable without implying attendance.

Activate validated products atomically per logical source. A failed replacement leaves the prior valid version available. Merge a partial re-export into its authorised coverage. Missing entries in an incomplete export do not establish deletion. Use explicit cancellation or a verified replacement policy for authoritative changes. A stale export cannot resurrect an event that was cancelled or a permission that was revoked.

### 4.3 Server actions

Use current authenticated command conventions, request validation and version checks. Map these responsibilities to the current endpoints where possible.

| Action | Contract |
|---|---|
| Inspect import | Stage safely, identify products, compute safe coverage and supported destinations, return a short-lived plan bound to the authenticated owner and inspected bytes. No resolver writes or photo charges. |
| Confirm import | Revalidate the inspected inputs, chosen products, scope, destination and consent. Commit consent and durable processing intent together. Reject changed inputs. Return the same receipt for an identical retry. |
| Read sources or impact | Owner only. Return safe summaries, scope and affected counts. Keep raw records out of general book and gallery payloads. Recheck access on every change link. |
| Extend or revoke permission | Require the expected permission revision. Recalculate affected scopes and invalidate stale work in the same transaction. Project editors cannot promote owner data. |
| Read receipt or changes | Report actual progress and distinct outcomes. Paginate with a stable result revision and owner authorisation. A receipt cannot grant access to an otherwise inaccessible book. |

## 5. Automatic matching in both directions

### 5.1 Choose work from the evidence that changed

| Trigger | Find and queue |
|---|---|
| Import, promotion or update | Union old and new time, place, text and spatial matches with existing dependants. Include unresolved photos with no dependency yet and strong automatic decisions that new evidence could contradict. |
| New or newly eligible photo | Query all authorised active evidence for its capture facts. Include compatible neighbouring photos, variants and recurrence occurrences. Trigger on device, Google Photos, Takeout, library and other supported ingest paths. |
| Corrected date, zone, device, sidecar or place | Revisit old and new windows and any dependent neighbours. A book-specific correction uses that book’s effective input. Keep original metadata. |
| Add existing photo to a book, duplicate upload or restore | Project the existing valid decision and independently check for dates, scoped clues or neighbours that change its applicability. Duplicate bytes need no new paid assessment. |
| Cancellation, removal, scope narrowing or ownership loss | Find dependants before purging links. Mark invalid automatic results ineligible immediately. Re-evaluate only the affected assets and scopes against surviving evidence. |
| Cover, size, crop, page order or title changes | Recompose the relevant layout. No place scan. |

**Cover in-flight photos.** Capture a consistent source revision and a durable high-water mark for library discovery. Scan relevant pre-existing assets in indexed, resumable chunks. In parallel, every asset readiness or attachment event reads the current source revision. Close the gap with a durable ordered change log or an equivalent transactional protocol. Recheck changed windows and scope versions before declaring completion. Never rely on wall-clock timestamps as a cursor. Test both interleavings around the activation transaction, including a photo whose upload started earlier and completed later.

**Keep the search targeted.** Use indexed overlap and region/name retrieval plus reverse dependencies. A changed booking should queue its old and new windows. A broad historical import may require a large, bounded backfill. Include book-specific capture facts even if the base library time lies outside the range. Coalesce overlapping work. For data with no usable index, use a bounded catch-up pass only over eligible uncertain candidates. Record incomplete coverage and retry work instead of silently dropping a page of results.

### 5.2 Resolve once where the facts are identical

1. Build the library candidate set from owner-authorised observations and photo evidence. Evaluate GPS and no-GPS cases under the same v2.1 rules. Join ambiguous fragments before filtering. A timed event and a matching reservation may describe one plan. Neither proves attendance by itself.
2. Reuse the result across books with applicable effective inputs. Compute a separate book result only where local time, authorised restricted context or independent in-book evidence differs. Discover those differences even when the library result is unchanged. Never feed a book-only conclusion back into another book.
3. Apply the existing confidence, contradiction and unknown-place tests to both previously unresolved and automatically assigned photos. Preserve compatible results. Replace or withdraw an automatic match only on a valid evidence change. A temporary service failure or an incomplete parse cannot erase an earlier match. Revocation immediately disqualifies revoked facts regardless of service availability.
4. Before commit, check the active owner, consent, effective source versions, asset eligibility, project membership, edits, decision versions, requested generation and lease. Discard stale work and leave any newer request pending. Do expensive retrieval outside database locks. Use deterministic lock order and idempotent operations.
5. Write through v2’s shared photo-placement command. Record the reason and dependencies even if the winning place stays the same. Avoid changing a book revision for a provenance-only change. Background decisions never mark an asset manually confirmed.

Preserve v2 §4.2 precedence, taking the first applicable result.

1. Explicit book place or explicit book clear.
2. Explicit library place or explicit library clear.
3. Valid book-specific automatic match.
4. Current library automatic match applicable to this book.
5. Unplaced.

An explicit clear remains empty until Undo or **Resume automatic placement**. If a local date, cancellation or contradictory scoped evidence invalidates the library match, suppress inheritance even when no book-specific candidate wins. Keep the photo unplaced in that book until valid evidence supports a result. Respect rejections and Skip under existing rules. Keep at most the v2.2 single useful optional question on the proof. A new source must never create a new list of decisions to work through.


## 6. From the library decision to the finished book

### 6.1 Apply changes consistently

1. Resolve the old and new effective place and **local capture day** for each affected book membership. Preserve owner and project overrides. A missing place or day has no memory. A source observation alone cannot create a visit, move photos between books or reattach a removed asset.
2. Use the existing v2 placement transaction and `syncPlaceDayMemories` or their current equivalents. Group by book, canonical place and local day. Reuse the matching memory or create it once. Reconcile old and new keys. Keep empty edited memories recoverable while removing them from visible counts.
3. For a small change update the affected projects in a consistent lock order. For a large one atomically record the library change, required project revisions and durable outbox tasks. Apply book updates in bounded batches. Coalesce multiple changes to the same book. Never hold locks over a network call. A retry can safely repeat the projection.
4. Keep the last consistent, permitted proof visible while ordinary changes settle. After revocation immediately suppress disallowed data and stale source-dependent disclosures. If necessary show an updating state for the affected content until safe. Independently validate expected membership, applied revision and preview hash before authorising an export. An unrelated book remains exportable.
5. An already authorised immutable export can finish against its saved scene under existing access rules. A new request for a stale preview must refresh the preview before exporting. Never silently substitute new pages or overwrite an old PDF, page ZIP or share link.
6. Reconcile Gallery, search, map, Your places, memory counts, page occurrences and owner Activity. Retain scope, filters, scroll, focus and selected photo. If a frame moves, navigate by asset and occurrence. If it vanishes, return to the photo with a short explanation and a valid next action. A stale deep link must never select the first photo in a different collage.

### 6.2 Protect the owner’s book

- Keep exclusions, intentional omissions, edited dates, reviewed selections, pinned photos, stack choices, crops and cover preference. Keep titles, notes and order attached to their proper scope. Do not erase work when a memory merges, splits or becomes empty. If a deliberate choice is temporarily incompatible, preserve it and surface only a concrete issue requiring the owner.
- Refresh diverse automatic picks for the changed visits. Preserve the 1–7 target, per-visit coverage, single-photo pages, automatic collages and the selected physical format. Never use a photo from the wrong day or place to fill a collage. Recompute captions, gutters, frame boundaries, resolution warnings, page numbers and placement links from the same scene.
- Use v2.2’s existing real proof, print renderer and file tests. Check the cover, affected pages, map and captions for private content. Rendering and opening a book introduce no new processing cost.

## 7. Implementation order

Keep a separate `docs/7book-v2.3-progress.md`. For each ticket record the actual code path, prior implementation status, evidence, open dependencies and next step. Use the repository’s active migration sequence. Never edit an applied migration. First establish both baselines in 23-00. Start **23-UI** immediately afterwards and carry it through every ticket. In parallel, begin the context work with the smallest owner journey through the full pipeline. Extend both to all required states. An existing v2.2 implementation is a starting point for comparison.

| Ticket | Depends on | Deliver | Exit evidence |
|---|---|---|---|
| **23-00 · Baseline** | Current branch | Trace v2, v2.1 and v2.2 status. Reproduce no-photo rejection, scope and attachment gaps where present. Inventory producers, permissions, billing, reads and writes. Record a photo-only baseline and protected files. Walk the reference and the current app before editing. | A01, A06, A14 baseline, feature register, reference captures, current screenshots and failing assertions for confirmed gaps. |
| **23-UI · Match the prototype across 7book** | 00, then runs alongside 01–05 | Start with shell → book → non-first frame → photo → place → Back. Compare this journey early. Apply §§2.4–2.6 to intake, libraries, editing, export, Reports, all account surfaces and new states. Adapt shared components, update affected project guidance and remove duplicate controls without losing features. | V01–V10, before and after evidence and a resolved differences register. Recheck earlier v2.2 screens even if their feature tests already pass. |
| **23-01 · Account import** | 00 | Extend owner staging, classification, revision storage and grants. Add first-run consent and source receipt. Import standalone ICS before the first photo. Separate context from mixed-upload pricing. | A01, A04, A06. One activation works with zero books and no paid rows. |
| **23-02 · Resolve in both orders** | 01 | Index capture and observation facts, including book overrides. Wire active-source lookup on new photos and selective backfill on new context. Reuse the existing combined resolver. | A02, A05, A07. Same final decisions in every import order. |
| **23-03 · Update books** | 02 | Connect effective placement, project revision tracking, membership, picks, collage reflow, search, proof publication and export safety. Ship the worked example first. | A02, A03, A08. Every eligible inheriting draft converges. |
| **23-04 · Manage sources** | 01–03 | Add correction, replacement, promotion, grant removal, deletion, partial re-export and stale-job cancellation. Rehearse existing permissions on isolated data. | A04, A05, A09, A11. No permission widening or stale revival. |
| **23-05 · Complete the customer flow** | 01–04 | Connect owner entry points, empty states, Activity, Reports, source details and change links. Update affected Help, UX regression tests and project guidance. Keep the ordinary book journey free of additional steps. | A06, A10, A12, A14 and V01–V10. Browser proof of the complete round trip. |
| **23-06 · Operational and release checks** | 00–05 and 23-UI | Validate isolation, event races, interrupted backfills, account fairness, costs, recovery and rollback. Run the full acceptance matrix on the current code. | A01–A14, V01–V10 and §9 with evidence. Record any unverified production gates explicitly. |

If an earlier dependency is incomplete, continue independent work and tests against the agreed interface. Integrate with the actual previous release when ready. Do not create parallel implementations or silently mark fixture-only paths complete.

## 8. Acceptance tests

### 8.1 Worked cross-book fixture

Use synthetic owners, sites and source files. Separate matching tests from propagation tests. In the propagation test, supply a deterministic resolver result at its existing test boundary. In the integration test, exercise real parsers and ranking with independently labelled evidence. No production resolver may contain fixture IDs or hard-coded winners.

Owner Ava has five eligible assets. Books **Coast** and **Weekend** share P1 and P2. P1–P4 have the same reliable Saturday capture day. P5 is on a different day outside the new evidence. Site X is supported by compatible, independent evidence. A Calendar plan alone is insufficient. A later Timeline stop plus existing visual clues resolves the branch. Set up P2 so its older, independently supported automatic match Y is displaced by the stronger evidence. Z is an explicit book-only correction.

| Asset | Before in All photos | After both approved imports | Coast | Weekend |
|---|---|---|---|---|
| P1 | Unplaced | X | X | Z, manually set |
| P2 | Automatic Y | X | X | X |
| P3 | Unplaced, no book | X | Absent | Absent |
| P4 | Explicit library clear | Still clear | No memory | Absent |
| P5 | Automatic, unrelated | Unchanged | Absent | Absent |

**Expected receipt when both books and photos exist before the final source arrives** — **2 photos placed · 1 photo moved · 2 books updated · 0 credits**. Count P2 once across the two books. There is one Saturday X memory with P1 and P2 in Coast, and one Saturday X memory with P2 in Weekend. Weekend retains its Z memory. P3 appears in All photos and in the owner’s place history without creating a book. P4 remains unplaced. P5 has no placement write. Any earlier file is byte-identical.

Then create **Highlights** from P1 and P3. Both inherit X. Upload an eligible sixth photo with a covered capture time. Give P6 a visible branch clue that requires the approved Timeline stop to distinguish X. Expect X on arrival without another context import, subject to normal new-photo processing approval. Remove Timeline while an earlier resolver job is running. With the fixture’s remaining evidence, P1 and P3 return to unplaced in inheriting scopes and P2 returns to Y. Weekend’s Z, P4’s clear, later manual edits and all frozen files survive. P6 becomes unplaced because its branch is ambiguous again. Re-import with fresh consent and compare resulting placements to the original successful run.

### 8.2 Release matrix

| ID | Exercise | Required result |
|---|---|---|
| A01 | Account with no books, no photos and zero credit balance. Import standalone ICS, supported phone Timeline and context-only Takeout individually. Close tab after safe handoff. | Each valid source is durable and owner-visible. Source consent is recorded. No project, photo, photo assessment, processing quote, false failure or live Calendar request is created. A later compatible photo finds the source. |
| A02 | Run §8.1 with photos first, sources first, split archives, reversed product order and one mixed import. Introduce a new book from existing photos. | With the same authorised facts and manual choices, compare final assignments, membership and current counts. Receipts reflect actual deltas per operation. An empty-library import places zero photos and a later P2 can go straight to X. Repetition adds no weight, charges or memories. |
| A03 | Share one photo across books. Try a book assignment, book clear, library clear, date correction, candidate rejection, Undo, Resume automatic placement and manual drag during a job. | Precedence holds. A corrected book date alone can change a book match. A stale worker loses. A protected choice never changes through re-import. |
| A04 | Upgrade an account with old project, batch and owner imports. Submit identical bytes for different scopes. Promote one, remove only the broad grant, then remove everywhere. | Zero silent promotions. A remaining valid grant works only within its scope. Duplicate observations count once. An old retry cannot restore removed permission. |
| A05 | Correct a moved recurring event, cancel a booking mirrored in Calendar, import partial coverage, then deliver an older export. Include floating times, daylight-saving ambiguity and photos arriving much later. | Old and new windows update correctly. No stale revival. A missing partial entry does not erase history. Permitted recurrence expands for later photos. Unsupported dates stay unresolved. |
| A06 | Context-only, mixed, photos-only, retry and promotion. Include duplicate assets, failed payments, a changed photo quote and insufficient credits. | Zero context charge, paid reassessment jobs, assessment ledger calls or duplicate debits attributable to context. Only approved eligible new photos can be charged. Receipts reconcile with Reports. |
| A07 | Missing GPS, misleading GPS, crowded market, two devices, pass-by, saved venue, settings-only Timeline, no overlap, combined fragments and variant copies. | Match only when supported. Prove the ambiguous case with each clue alone, then combined. No venue solely from a plan, proximity, a list or duplicated evidence. |
| A08 | Change a visit in an edited, exported book with collages. Test an archived draft, a legacy book and a new book. Move a secondary frame and change size. | Correct place-day membership, preserved edits, current frame links, print coverage and proof. Reuse v2.2 T17–T18 across the format catalogue. Validate actual PDF and page files. No stale new export. Earlier bytes match. |
| A09 | Remove, narrow or delete an active source during processing, lose access or delete the account. Retry old receipts and resume old jobs. | Immediate access denial. No later write with revoked facts. All dependants recompute or become safely unavailable, unrelated sources survive and private data is purged. |
| A10 | Open source receipt → changed photo → book → visit → another page → Back. Repeat from Reports, Your places, a deep link and a narrow phone layout. | Correct book, selected occurrence, date, filters, scroll, focus and return. No stale page link or exposure of a different book. Counts reconcile after reload. |
| A11 | Second owner with identical bytes, invited editor, viewer, received photo, revoked share, unauthorised direct route and a book shared after matching. | No foreign reads, source actions or cross-owner effects. Inspect network bodies, search, maps, activity, notifications, shared payloads, caches, logs, prompts and actual files for seeded private markers. |
| A12 | Unsupported file, corrupt split part, oversized archive, offline resume, cancellation before activation, failed replacement, dual-tab submission and retry. | Accurate state and a single recovery. Previous valid grant remains authoritative. No duplicate receipt for a retry, unsafe parsing or phantom “complete”. |
| A13 | Force activation, upload completion, reuse, project attachment, edits, expiry and revocation in both transaction orders. Stop the worker mid-page and restart. | No missed eligible asset or stale commit. Newer generations survive, leases recover, queues drain, project and library revisions agree. No duplicate change or unrelated work. |
| A14 | Repeat baseline without context, then use a large library well beyond the UI page limit. Change one small booking. | Normal photo-only behaviour and cost are unchanged. No required review. Find distant matches beyond pagination. Demonstrate bounded index reads, no blanket rescore and no cross-account starvation. |

### 8.3 Required visual and interaction checks

Run these checks against the production implementation in an isolated test environment. **V01–V10 are release criteria alongside A01–A14.** Passing domain tests, matching brand colours or showing a screenshot of the walkthrough cannot establish that the real app passes.

| ID | Capture and exercise | Pass condition |
|---|---|---|
| V01 | Start, My books, global navigation and an open book | Header composition, navigation order, current state, cover scale and primary action agree. Resume works. No duplicated rail or second book menu. |
| V02 | Select photos, quote, progress, ready proof and first export | The same visual sequence leads to a usable book with zero compulsory edits. Costs and approval are truthful. No added configuration, review or design step. |
| V03 | All photos and book Photos, filters, selection, bulk action, photo detail and reuse | Comparable density and control placement. Selection does not move tiles. Search and selection survive Back. A library action cannot silently become a book edit. |
| V04 | Memories by day and place, Your places, return visits and scope changes | Distinct book and library contexts. Open the correct dated visit and page, then restore filters, focus and scroll. |
| V05 | Cover, single page, two-page spread and a collage with the secondary frame selected | Book remains the largest visual object. Compare page bounds, outline, thumbnail selection, tray and page strip. Run §2.4’s bicycle journey with a corresponding non-first production asset. Return to the same occurrence. |
| V06 | Crop, swap, switch positions, cancel, Undo, size preview and applied reflow | Same action locality, immediate feedback and recovery. Adjacent choices survive. Switching orientation retains the selected asset or explains its absence. All supported sizes remain available. |
| V07 | Reports by period, receipt, linked upload, earlier export and new download | Comparable hierarchy and direct links. Reconcile the actual ledger and files. An earlier download stays unchanged after an edit. |
| V08 | New account-wide consent, existing source, impact, removal and interrupted update | Compare with the closest walkthrough receipt and confirmation. Use §§2–3 for new controls. Explicit scope, safe exit, accurate status and correct return. No literal copy of book-only consent. |
| V09 | Every remaining register entry, including authorised account tools, legacy access, empty, dense, busy and failure states | State the nearest prototype pattern and demonstrate its application with an actual screenshot and working entry and return. Every retained feature has a usable path. |
| V10 | Responsive navigation, resize, touch, keyboard, reduced motion and live transitions | No hidden primary action, overlap, unintended horizontal scroll, focus loss or jumping control. Capture motion as well as the resting layout. Check the selected page and frame across breakpoints. |

### 8.4 Evidence and correction loop

1. **Before implementation**, preserve the current app baseline. Open and operate the supplied HTML separately. Capture matched reference states for V01–V07 and the closest reference patterns for V08–V10. Use consistent viewport, browser, device scale, locale, font readiness, scroll position and comparable synthetic content. Use the same photo ratios, item counts and selected frame where possible. Keep test imagery private and out of the shipping app.
2. **Compare on desktop and mobile.** For each demonstrated state place the walkthrough and real app captures side by side at **1440 × 900** and **390 × 844** CSS px. Keep the previous app capture for review. For new states, label the closest reference and the intentional difference. Compare the shell and proof at **760/761** and **800/801** px. Run the repository’s full core-view matrix including 768 × 1024, 1024 × 768 and 1920 × 1080, representative Firefox and WebKit, touch, zoom and 320 CSS px reflow. Use isolated synthetic accounts.
3. **Measure and inspect.** Compare section order, heading and button scale, bounds of the proof and frame, whitespace, gutters, first visible content, control positions, wrapping and colour roles. Record matched bounding boxes and relevant computed styles. Check click, tap, keyboard and Back sequences, visible feedback and extra required steps. Capture before, during and after meaningful motion with traces. An image diff can flag drift. Inspect image areas, framing and layout even where different fixture pixels prevent direct matching.
4. **Correct unexplained differences.** Classify each mismatch as a defect to fix or a necessary adaptation. The latter needs the specific requirement, customer benefit and evidence of the closest workable result. Examples include a real consent disclosure, accessible target, long title or accurate print constraint. Existing CSS, implementation convenience and feature completeness are insufficient reasons. Fix defects and repeat the same comparisons. Never edit the reference, hide controls or replace approved baselines to manufacture a pass.
5. **Deliver reviewable evidence.** Link a comparison index from `docs/7book-v2.3-progress.md` with one row per screen, state and viewport. Include test ID, role, input, reference image, previous app, final app, trace or measurement, difference, action, retest and status. Keep files in the project’s restricted test-artifact location. Provide the index and a short list of remaining differences in the handoff. Have an independent reviewer inspect the result under the project review rules. Record unavailable review honestly.

Use **PASS** only for a verified matching experience or documented, justified adaptation that satisfies the applicable review rules. A known material mismatch is **FAIL**. Missing reference, unavailable browser or missing required evidence is **BLOCKED**. Continue independent work while blocked. Do not declare v2.3 visually complete or ready for release with an unresolved required check.

## 9. Evidence, rollout and rollback

**Verification.** Run the checkout’s actual typecheck, unit tests, build, migration checks, worker integration, renderer proof and browser commands on isolated data. In the supplied snapshot the initial checks are `npm run typecheck`, `npm test` and `npm run build`. The unit script alone does not run the independent evaluations. Extend the current v2.1 context evaluation and repository browser journeys. Exercise an authorised import through a real background worker, library result, two proofs and verified downloads. Record parser variants actually tested. Inspect desktop and mobile states, touch, keyboard, reduced motion and screen-reader feedback under the existing UX acceptance matrix.

**Performance proof.** Use a seeded library large enough to exceed all paging boundaries. A suggested scale fixture is 100,000 owner assets, 50 editable books, repeated assets and a second account with an ordinary import. Measure queue age, candidate rows, unique assets scored, books changed, provider calls, credits, retry counts and time to a consistent proof. Compare results against an exhaustive offline oracle on a smaller fixture. A narrow change must miss no eligible window and must not iterate through the entire account. Record query plans and measured limits. Use the results to establish realistic performance budgets.

**Release gate.** Require passing A01–A14 and V01–V10, the comparison index, a completed feature register and relevant v2.1 and v2.2 regressions. Unresolved visual drift, missing comparison evidence or a lost feature blocks release. Block release for any unintended grant expansion, owner leak, duplicate charge, lost explicit choice, missed eligible photo, stale write, incorrect membership or changed frozen file. Compare correct placements, wrong venues, abstentions, grouped questions and active time against the existing independently labelled baseline. Keep the previous quality thresholds. Do not claim the ten-minute target or production readiness from fixtures alone.

**Rollout.** Add backward-compatible records and indexes first. Inventory grants and classify consent without widening it. Run a read-only comparison on authorised isolated inputs. Compare expected assignments, omissions and project changes. Enable for internal accounts, then a small authorised cohort, then expand only after review. Keep public rollout, customer trials, external credentials and real charges separately authorised.

**Rollback.** Independently disable activation of new broad grants and automatic writes while keeping revocation, privacy enforcement, manual changes, photo-only processing and frozen downloads working. Drain or invalidate old leases. Reverse a bad rollout by attributed operation and expected revision only where no newer edit supersedes it. Recompute affected keys through the normal command from still-permitted evidence. Never restore removed source data, broaden permission, reactivate live Calendar or overwrite user edits. Rehearse on a copy first.

**Definition of done.** The working app follows the walkthrough throughout the customer journey. Every material design difference has been corrected or justified and verified. The owner can authorise each export once, in any order. Every eligible existing and future photo can benefit. The right books reflect the right effective decisions automatically. No owner has to select books, re-upload photos, pay twice or rebuild memories to make that happen.

