# 7book v2.5 — Rediscover your life

**Implementation plan · 21 December 2026 · Based on the supplied post-v2.2 source and the proposed v2.3 and v2.4 contracts**

> “I didn’t realise we’d been back so many times. I’d love a book of that.”

**Before applying v2.3**, see §3.2. The highest-value preparation is to preserve old and new placement keys on changes and record safe visit attribution when future exports are made. No discovery interface needs to ship in v2.3.

**Reading guide** · Product and research §§1–2 · Source audit and upstream work §3 · Customer journey §4 · Data and export history §§5–6 · Story selection and Then & Now §7 · Preview and creation §8 · Engineering and tickets §§9–10 · Acceptance and pilot §§11–13

## 1. What to build

**Let someone open My books and discover a book they never thought to make.** Start with a handful of accurate, private previews made from photos already in their library. The useful surprise is the connection between visits. The reward is a finished, editable book they can keep.

Build the first complete example around **one place, years apart**. Imagine seven visits to Brighton Beach between 2017 and 2025, spread across phone uploads, an older book and photos still sitting in the library. The same row of bathing boxes appears in two photographs eight years apart. Five visits have never appeared inside a retained 7book export. No one has made an album connecting them.

On **My books**, below the customer’s own books, a card shows the two real, dated views.

> **Brighton Beach**  
> 2017–2025 · 7 visits  
> **Preview**

Opening it takes the owner straight to the facing photographs. They can turn back to the cover, page through all seven visits and reach the closing page. **Make this book** opens the real draft at the same spread. They can continue straight to the usual export checks or change one thing. Leaving the preview creates nothing. The seven visits remain separate memories. Previous books are untouched.

This example is illustrative. The **Then & Now** treatment requires the actual photos, dates, framing and printed layout to support it. If those conditions fail, the same library may still deserve a straightforward **Brighton Beach · 2017–2025** book.

### 1.1 Release decisions

| Decision | v2.5 behaviour |
|---|---|
| What discovery produces | A small set of reproducible, validated book proposals. Only explicit acceptance creates a normal owner book. |
| What it discovers | Returns to one place, verified Then & Now spreads, coherent visits yet to appear in an export, and a broader retrospective from different places in a well-represented year or period. |
| Where it lives | One optional **Book ideas** section within **My books**, plus relevant links from existing library views. Zero to three distinct ideas at once. No new tab, feed, inbox, badge or weekly email. |
| How it starts | Use an existing documented permission only if it covers private resurfacing. Otherwise offer **Find book ideas** once, alongside a quiet explanation and access to exclusions. After activation, refresh automatically. No repeated prompts. |
| What is automatic | Discover connections, reject weak ones, select a scope, edit, size, validate, rank and keep previews current. The owner can preview, make or hide. No clustering, weighting or confidence controls. |
| What a memory means | One canonical place on one reliable local day. A library visit is a derived view of that key. A book memory exists within its book. No trips, new permanent groups, synthetic places or cross-day collages. |
| What counts as success | A book the owner wants, a preview they recognise when they open it, and a finished file in under ten minutes of active effort. Measure the original upload path separately and add zero mandatory steps there. |

**The division of work.** v2.3 answers *where and when was this photo taken, and where may that result be used?* v2.5 asks *which visits belong in a book together?* v2.4 answers *which pictures, layouts and length make that book work?* v2.2 supplies the familiar way to browse, edit and export. A discovery result can use a place. It cannot write a place back, increase confidence in its own evidence or alter another book.

### 1.2 The important boundary

Selecting **the scope of a new idea** is allowed. Once a scope is presented, every included eligible visit must be represented inside the book. The editor cannot drop a difficult visit to improve its score or fit a page target. If proposing highlights from a large year, say **Highlights of 2025** and show exactly how many visits are in the selection. Reserve **All 12 visits** for a verified complete set within the declared scope. Never imply complete lifetime coverage. Existing user-created books keep all their existing coverage and editing rules.

Deferred beyond this release — face recognition, personal biographies, automatic relationship labels, emotion or life-event inference, generative captions, global visual theme mining, automatic printing, social sharing of ideas, and automated modifications to existing books. No new external photo analysis or import integration is required.

## 2. What the research changes

The sources below inform the design. The number of cards, cut-offs, performance budgets and release criteria in this plan are proposed engineering decisions to test with 7book users.

| Evidence | Practical consequence for 7book |
|---|---|
| [Chronoscope, CHI 2023](https://hcirxiv.org/2023.chi.327/) explored connections across time in four households over three months. [Photobox, Microsoft Research](https://www.microsoft.com/en-us/research/publication/designing-for-slowness-anticipation-and-re-visitation-a-long-term-field-study-of-the-photobox/) studied intermittent photo rediscovery in three homes over fourteen months, including initial frustration. | Make time visible. Lead with a concrete connection and leave it in place long enough to return. Compare a stable shelf against an annual-only baseline. These small studies cannot establish the ideal frequency or demand for books. |
| [Google Photos’ memory features](https://blog.google/products-and-platforms/products/photos/new-memories-features-look-back/) describe finding visual patterns and controlling resurfacing. [Apple’s Photos safety guide](https://support.apple.com/en-asia/guide/personal-safety/ipsa4c9edc62/web) describes featuring a person, place or memory less often. | Give customers control before and after resurfacing. Exclude dates, places and individual photos at the source of every proposal, including its cover. Do not build identity matching for this. |
| [PastBook’s app](https://pastbook.com/en_au/app/) offers automatic selection and a preview. [Mixbook Story Mode](https://www.mixbook.com/try-story-mode) starts from the story someone describes. | A usable preview is an established product pattern. 7book can supply the idea itself from library history. Requiring the owner to describe it first would miss the discovery opportunity. Marketing claims do not establish quality or time saved. |
| [Obrador, de Oliveira and Oliver, Supporting Personal Photo Storytelling for Social Albums](https://ic.unicamp.br/~oliveira/doc/ACMMM2010_Supporting-personal-photo-storytelling-for-social-albums.pdf) evaluated an automatic starting selection with 12 people. | Measure editing effort and which photos survive in the final book. Test owners with their own photographs. A social-album study cannot validate print quality, personal significance or 7book’s ranking weights. |
| [Google Research, DELG](https://research.google/pubs/unifying-deep-local-and-global-features-for-image-search/) combines global retrieval with local features. [OpenCV’s feature matching tutorial](https://docs.opencv.org/4.x/d1/de0/tutorial_py_feature_homography.html) demonstrates robust geometric verification. | Shortlist with existing embeddings, then test whether stable background features line up. This transfers the two-stage idea to personal photographs. It does not establish identity, exact camera pose or a reliable threshold for this library. |
| [pgvector’s official documentation](https://github.com/pgvector/pgvector#querying) explains exact search and approximate index/filter trade-offs. [Carbonell and Goldstein, MMR](https://www.cs.cmu.edu/afs/cs/Web/People/jgc/publication/MMR_DiversityBased_Reranking_SIGIR_1998.pdf) balances relevance and redundancy in retrieval. | Start with bounded exact comparisons within an owner’s place. Apply the diversity principle to whole **ideas** so the same outing cannot dominate three cards. Keep v2.4 in charge of within-book variety. |

**Why this approach fits the current stack.** A calendar-only “on this day” generator misses meaningful repeated places. A global image search can connect two interchangeable cafés and has no concept of which visits already made it into a book. An LLM reading raw Takeout or the whole library would add disclosure, expense and explanations that are hard to verify. Use place and time to establish facts, image evidence to improve composition, and actual export history to identify gaps. Benchmark that decision against simpler methods before expanding the models.

## 3. Start from the right checkout

### 3.1 Evidence and dependencies

The supplied source export, `Pasted text.txt`, has SHA-256 `8f9e519a8387999e7869d76ebbff1e013c896296d5288d82504f447b8e96aff7`. The inspected tree includes migrations through `088_device_receipt_observed.sql`, a v2.2 progress record, the walkthrough and a v2.3 plan. The package version alone does not establish release status. This was a static review. The progress record leaves production-mode smoke and proof-opportunity follow-ups open. Check the actual branch, migration head and running routes before editing. Do not renumber or edit applied migrations.

| Area | Observed in the supplied v2.2 code | Consequence |
|---|---|---|
| Home | `apps/web/app/page.tsx` gates the new experience. `BookCollection.tsx` renders real projects with covers, search, sort, selection and archive. | Keep those queries, counts and controls about real projects. Load ideas independently. A failed discovery read cannot take down My books. |
| Place and day | `packages/domain/place-day.ts` has `reliableCapture`, `effectivePhotoPlacement`, `placeDayKey` and `syncPlaceDayMemories`. `personal-places.ts` combines results for browsing and may include context-only places. | Page owner assets, then read effective **library** placement. Never count directory rows or per-book memory IDs as independent visits. |
| Visual features | `models.lock.json`, `packages/ai/index.ts`, `services/image/main.py` and the migration for `asset_embedding` support normalised 768-dimensional SigLIP2 features. `resolve-places.ts` already checks space, preprocessing and checksum. | Reuse compatible features. The bounded similarity visualisation in `photo-similarity.ts` has different scope and sampling. It cannot serve as a library index. |
| What was exported | `packages/book/occurrences.ts` separates cover and interior frames. `packages/domain/books.ts` makes snapshots. `apps/renderer/main.ts` marks success and eventually clears expired artifacts. | Derive usage from completed immutable scenes. A snapshot row, draft, upload, or downloadable-files list alone gives the wrong answer. |
| New projects | `packages/domain/projects.ts` has `createBookFromPhotos` and a transactional creator with hosted entitlements, notifications and idempotency. `library.ts` and membership helpers attach assets or batches. | Preview must stay outside this path. Extend the transactional creator at acceptance to preserve the proposed title, exact membership and sequence. |
| Proof | `packages/domain/books.ts` can repair picks while reading a real book. `packages/book/layout.ts` derives side, text, frames and sections. `packages/book/PrintPage.tsx` displays them. | Use a pure composition adapter and the production page renderer. A hidden project or a screenshot mock would make preview unreliable. |

**Expected v2.3 contract.** Read its §§2–6 and §§8–9. Library context can arrive independently before or after photos and affect authorised existing and future assets. Consume resolved placements and invalidations, including old and new keys, revocation and narrowed scope. Manual placement and explicit clearing retain precedence. Owner, project and batch scope remain separate. The plans in this pack do not establish that this code has shipped.

**Expected v2.4 contract.** Read its §§3–6 and §§9–10. Reuse the editor’s pure input, layout, reachability, composition and validation stages, stable revision checks, edit protection, preview and existing export. Function names below describe responsibilities. Map them to actual equivalents. If v2.4 is unfinished, work on the private visit projection, use history, offline candidates and tests now. Keep public discovery off until a real editor round trip passes. Do not introduce a second editor to work around the dependency.

### 3.2 Small upstream changes worth making now

| When | Contract to add or verify | Why it saves work |
|---|---|---|
| During v2.3 | Emit an owner-scoped placement change with asset ID, prior and current canonical key, evidence/scope revision and reason. Include unbooked photos, alias merges, manual clears, deletion and source removal. Support replay after interruption. | Discovery can update two affected visit buckets without scanning every photo or reading Calendar again. |
| During v2.3 | Expose a single predicate for owner-wide reuse and permitted label display, plus a synchronous revocation barrier before background recomputation. | An old thumbnail, queued job or stale page cannot bypass a narrower grant. |
| Next safe export migration | Record successful completion time durably and freeze private, scope-safe visit attribution alongside new snapshots. See §6. | Older exports can prove photo use well before they can prove historical place-day coverage. Start collecting trustworthy evidence early. |
| During v2.4 | Separate composition inputs from project persistence. Support stable logical visit IDs and a repeatable visual digest, plus optional paired layout constraints. | The owner can see a genuine proposal before using a book allowance. |
| During v2.4 | Preserve a committed system composition until a material edit or eligible change, with explicit provenance for deliberate echoes. | A worker cannot reshuffle the new book immediately after acceptance. |

These are proposed coordination points. They require no visible v2.3 settings and no v2.5 UI in the earlier releases. If those releases have already landed, implement missing seams additively in v2.5.

**Optional addition to the v2.3 Codex brief**

> As part of the existing v2.3 work, make owner-level placement invalidations replayable with both prior and current canonical place-day keys, effective grant revision and removal events. Include photos outside books. Where the snapshot and export paths are ready, privately freeze only permitted visit attribution at snapshot time and record a durable success timestamp when rendering succeeds. Test source revocation, corrected dates, restricted scopes, retry and download expiry. Preserve existing customer behaviour. Keep discovery, ranking and book proposals for v2.5. Record any remaining dependency in the v2.3 progress log.

## 4. The customer experience

### 4.1 Fit the walkthrough

Open the bundled `7book-v2.2-walkthrough.html` in a real browser before design work. Its SHA-256 is `edcf3c5d6c284537fa490d083c8bb1cca3025659b0f73d33f4bbb036b56e2696`. It demonstrates the existing brand, navigation, proof and return patterns. It has no v2.5 screen. Use the closest demonstrated patterns below for new states and the real product’s access, billing, consent and print rules. Keep demo data and code outside production.

Retain the plum horizontal **My books · All photos · Your places · Reports** header. Use the existing warm paper, type, outlined tactile buttons, restrained coral and butter accents. Follow the 93% / 1180 px content rhythm, roughly 44 px touch targets and existing focus states. Photographs do the explaining. No glossy AI badge, score, confidence meter, settings wizard or second navigation system.

| Where the intent arises | What the owner sees and does | Result and return |
|---|---|---|
| My books, returning owner | Keep **Add photos** and resume first. Put **Book ideas** after the first visible row of real books, visually separate from the project grid. If there are many books, keep the rest continuous and accessible. | Cards open a private preview. Search, bulk selection, sorting, archived results and project counts remain project-only. Hide the section while searching, selecting or viewing the archive. Return restores scroll, focus and previous state. |
| Photos already uploaded, no books | Keep the existing first-book action. When authorised and ready, show the strongest idea below it. | A first book can come entirely from library assets. Never ask for a second upload. Keep the discovery action out of an empty library. |
| Your places → one place | For an already qualified idea, show a small **Preview book** action beside the dated visits. Keep the normal manual path for any place. | The same idea ID and revision open at the matching spread. Back restores place, filters, visit and selected photo. A place directory entry with zero photos never qualifies. |
| All photos | Add **Not in an exported book** to the existing filter pattern, with a short scope note. Retain multi-select and create-from-selection. A relevant ready idea can appear once in the filtered header. | Filter the full authorised owner result set server-side, with stable pagination and selection. Preview opens the same proposal. Back restores query, sort, selection and scroll. No hidden alteration to user selection. |
| Idea → photograph | Existing proof viewer, page strip, keyboard paging and zoom. Open a frame to see the owner’s library photo and place, with a direct return to that exact preview occurrence. | Preview actions are read-only except for hide and create. An intentional library correction uses the normal editor and invalidates affected previews. Return to the same frame if still valid, otherwise offer the refreshed spread. |
| Idea → Make this book | Show the existing entitlement or real cost consequence before committing if applicable. No second intake. | Open the regular **Photos · Memories · Book** view at the viewed spread. Edits, collages, physical size, length, covers, maps, Undo, reports and export all use normal commands. Resume now opens this draft. |
| Account → Book ideas | **Show book ideas**, **Hidden ideas**, **Excluded photos, dates and places**. Allow restore. | Changes take effect across discovery surfaces and devices. They do not delete photos or edit books. Returning to a hidden item never reactivates it implicitly. |
| Reports | Preserve real upload, context, cost and export receipts. | No per-candidate jobs or review tasks in customer reports. Actual authorised project creation and export appear through ordinary records. |

**Card design.** One genuine cover or two actual crops with visible dates, one title, one short factual line, **Preview**, and a labelled overflow action. Example titles are **Back to Brighton Beach**, **Highlights of 2024**, **Autumn 2022** only where season is reliable, otherwise **March–May 2022**. Never infer a holiday, companion, relationship, favourite, occasion, hometown or “first ever”. Prefer dates over inferred seasons. Keep generated labels editable when the book exists.

**Preview design.** Use the existing proof shell with **Back**, title, a concise count such as **7 visits · 18 inside pages**, and **Make this book**. The count comes from the scene. For a pair, open at the pair with a clear route to the cover. Otherwise open at the cover or first real page. **About this idea** may show one factual sentence and the included dated visits. No explanation is needed on every card. A caption like “Taken here in 2017 and 2025” is sufficient. If “Now” would imply a recent photo misleadingly, use both years without that word.

**Phone.** Use the existing single-page proof at narrow widths. Give the pair a fitted, legible two-image overview with dates and a route to each full page. Keep the actual book geometry unchanged. Use stacked cards or a visible list with a clear **Show all 3** if compacted. Never require swiping or dragging. Back, Escape, refresh and deep link must work. Preserve state with opaque owner-bound references, never raw place, date or photo names in URLs.

### 4.2 Resurfacing controls that people can trust

1. When new permission is needed, use a quiet invitation, **Find book ideas**. Supporting copy can read “Use photos in your library to suggest private books.” Put **Choose what to leave out** alongside it. Do not display a personalised example before permission. **Dismiss** hides the invitation and leaves the account setting available. Preserve the app’s existing legal and consent requirements.
2. **Hide idea** removes that story promptly, offers **Undo** and persists a stable suppression across rescans, title changes, cover changes and ranking versions. Do not immediately replace it with a close variant. A new visit to the same place does not erase the choice. Use the place, time window or stable subject key plus overlap checks. Never expand one hidden annual idea into a blanket ban on that year’s photos.
3. **Leave out…** offers **This photo**, **This place** or **Dates…** where meaningful. Name the scope, e.g. “Leave this place out of future ideas.” Exclusions apply before candidate generation and to alternative photos, cards, covers, maps and previews. Propagate photo exclusions to known copies. Keep intentionally excluded days excluded after timezone corrections by using effective local days and preserving explicit asset exclusions. Use existing authorised hidden-person data only when already available. Do not imply untagged occurrences can be found.
4. **Turn off book ideas** immediately hides all personalised surfaces, cancels future work, revokes preview media access and retires derived proposals. Retain only minimal preferences needed to enforce exclusions under the existing retention policy. Accepted projects and exports stay intact. Ordinary uploads, manual browsing, place correction and export still work.
5. For a merged place, carry exclusions to the merged identity. For a split, quarantine affected ideas until provenance can safely map exclusions. No account-wide identity graph. Do not automatically resurface private labels, home/work locations, sensitive venues, restricted events or ambiguous place categories. A durable label is insufficient evidence of suitability. Start with known public, display-safe classes and existing content protections. For unknown safety, abstain from proactive display. Keep normal authorised manual access.

**States.** Before a result is ready, the owner can leave. A user-initiated check can briefly say **Finding ideas…**. A quiet empty home is valid. On an explicit empty check, use **No ideas yet** with **All photos**. On a transient failure preserve valid previews, keep books usable and offer **Try again** only where the person requested it. If permission changed, clear affected media immediately. Show **This idea has changed** and **See updated preview** only when there is a safe replacement. Otherwise use **Back to my books**. A second acceptance opens the existing book. No suggestion counter to clear.

## 5. Build a trustworthy library view

### 5.1 One fact per eligible asset

Use the current TypeScript domain layer, PostgreSQL, existing workers and bounded local image service. Keep ranking pure and testable. The working flow is **owner facts → dated visits → candidate scopes → v2.4 proof → diverse shortlist → explicit project creation**. Each step has a versioned input and a rejection reason available to tests.

1. Start from the signed-in owner’s assets, including photos never attached to a book. Page by a stable key with a change watermark and catch-up pass. Use bounded IDs with `effectivePhotoPlacement(tx, owner, null, ids)` or the v2.3 equivalent. Enforce owner in joins to decisions, aliases, originals, embeddings, history and thumbnails. A book editor, whole-library viewer or photo-share recipient has no discovery rights to another owner’s library.
2. Require a ready, usable original or approved restorable source under existing print rules, current processing state, no deletion, pending removal or cancellation, appropriate rights, valid owner permission and scope. Recheck before preview and creation. A ready row alone is insufficient. Avoid triggering paid processing. Respect library-level hide, suppress and explicit exclusion. Do not copy private project-specific keeps, notes, exclusions, shared selections or local corrections into a global preference.
3. Require a trustworthy effective library place and local capture day for automatic book proposals. Respect manual dates and clears, candidate fingerprints and v2.3 revocations. Use canonical owner place identity after supported alias resolution. Names, town proximity, matching text and GPS jitter alone cannot merge visits. Never cast a UTC instant to a date or substitute upload year. Withhold conflicting or UTC-only days until reliable local facts exist.
4. Group with `placeDayKey(place_id, local_day)` within owner. Deduplicate the union of imports and book memberships. Two visits to the same café on one local day are one memory under 7book’s rule. Two different venues that day are two memories. A return after midnight is separate. Repetitions across books never increase the number of visits.
5. Within a visit, collapse exact content and proven variants using checksum, capture provenance and the existing duplicate/stack logic in `packages/selection/index.ts`. Keep source IDs and the best authorised printable representative. Use near-duplicate similarity to reduce redundancy. It alone cannot prove that two years-apart shots are the same photo. Quarantine conflicting dates on copies from pair evidence. Respect deliberate stack choices at the correct scope.
6. Materialise minimal summaries for changed visits. Keep counts, first/last safe times, owner-scoped asset references, bounded representative IDs covering different shots, print readiness, coverage state and dependency versions. Large candidate searches work on **visits**. The v2.4 editor can inspect all permitted photos in the chosen visits before the proposal is frozen.

Unplaced photos stay in **All photos** and the ordinary resolution pipeline. They can qualify for an asset-use filter without qualifying for a memory. No calendar event, starred place, saved map, ticket, context-only stop or photo in somebody else’s shared book creates a discovery visit by itself. Do not re-read raw Takeout files or call live Calendar.

### 5.2 Stitching evidence without counting it twice

Suppose owner-authorised Timeline and Calendar evidence resolve two formerly unplaced photographs at the same venue in 2019. The resolver emits a single effective placement per photo. A new 2025 visit now gives a previously weak story enough visual range. History shows the 2019 visit was absent from exports. Existing image features identify similar viewpoints. A preview proves that a facing comparison is printable.

Each layer answers a different question. Use the resolver’s final decision once. Calendar, an imported reservation and an email describing that same reservation cannot count as three independent visits or as extra ranking votes. Discovery cannot upgrade a low-confidence place because the result would make an attractive book. If the source is revoked, the 2019 photos leave discovery immediately unless independently authorised evidence still supports them. Recheck all affected proposals. A previously accepted book follows v2.3 draft rules, with its manual edits protected.

## 6. Define “not yet in a book” precisely

**Use the phrase “Not in an exported book”.** Clarify on demand that this checks retained finished exports from this 7book account. The app cannot know what someone printed, downloaded, published elsewhere or deleted in the past.

### 6.1 Derive a durable use history

- Scope the scan to owner and snapshot. Require a matching successful export job on **owner, project and snapshot**. Do not filter by project archive status, signed URL, artifact presence, recent list limit or download expiry. A failed retry does not erase an earlier success.
- Parse the frozen `book_snapshot.scene` using the version-compatible `bookOccurrences(scene)`. In the supplied implementation, pages carrying a memory contribute interior frames and a Title page contributes cover occurrences. Map and directory artwork are decorative. Confirm supported legacy scene versions. Store distinct `(owner, snapshot, asset, role)` rows. Panorama halves, multiple frames and repeated exports of the same snapshot must not double count the photograph. Keep project identity for distinct-book counts.
- Do not count `snapshot_asset` on its own. It is a render dependency. Current picks, `readBookOccurrences` of a draft, membership in a batch and merely starting an export do not prove success. A draft can still suppress an almost identical competing idea.
- At snapshot creation in `packages/domain/books.ts`, freeze a private side record mapping the actual interior assets to logical keys when library-safe attribution is verified at that revision. Keep restricted project-only details out of discovery. Never add private facts to the PDF, public scene, shared payload, analytics or export manifest. The current export path can reuse a snapshot by project and content hash. On conflict preserve the original attribution and never fill a missing historical key from mutable facts on a later retry. If a newer attempt requires different attribution, store separate attempt-scoped proof and deduplicate use at the original snapshot level. Publish derived use only after success. Add durable `completed_at` in the renderer success transaction for future exports. Legacy artifact completion time is useful when present. Otherwise leave it unknown.
- Backfill retained completed snapshots in resumable chunks. Historical scene memory UUIDs do not necessarily establish their original place-day. Recover a key only from immutable, permitted evidence frozen with that export. Do not join today’s mutable memory or infer a historical key from a display name. Track completeness per owner and affected cohort. While history is incomplete or a scene cannot be parsed, withhold strict negative claims it could affect. A neutral chronological idea can still qualify.
- Reconcile alias merges and corrected dates conservatively. A matching already-used asset can disprove a claim of total novelty even when the old key is unclear. Preserve a positive asset-use fact independently from a claim about a historical visit. Honour deletion cascades and account erasure. Invalidate affected summaries before rebuilding. Do not create a hidden archive of deleted personal history.

An illustrative starting query for backfill, with bounded keyset pagination added in implementation, is

```sql
SELECT s.owner, s.project, s.id, s.scene
FROM book_snapshot AS s
WHERE s.owner = $1
  AND EXISTS (
    SELECT 1 FROM export_job AS e
    WHERE e.owner = s.owner
      AND e.project = s.project
      AND e.snapshot = s.id
      AND e.state = 'done'
  )
ORDER BY s.id
LIMIT $2
```

### 6.2 Keep the questions separate

| Question | Rule |
|---|---|
| Has this photo appeared? | A confirmed interior **or cover** occurrence means yes. Apply to proven identical copies and conservative variant families for suggestions. Map thumbnails alone do not count. Preserve the distinction between exact use and a related variant in photo detail. |
| Has this visit appeared inside? | At least one verified interior occurrence attributed to the canonical place-day. A cover alone does not cover the visit. Outcomes are **covered**, **uncovered**, **unknown**. Unknown is never treated as uncovered. |
| Is this a fresh picture from a familiar visit? | An unused asset in a covered visit. It can improve a retrospective. It cannot justify a claim of a newly discovered visit. |
| Is this an unpublished-memory candidate? | Require an uncovered visit with at least one eligible unused photograph. For a strict book, **every** chosen visit must be uncovered and every photo, including the cover, unused. Never use a covered visit as filler. |
| Is there already a book? | Check current owner drafts and retained exported scopes separately. Avoid proposing an almost identical book. Where appropriate use the existing Resume path. Draft-only photos remain eligible for the factual export filter. |
| Is this “since my last book”? | Capture time, import time and successful export time are different. A late upload from 2012 is an older gap. Defer this label unless a well-defined series has a reliable coverage boundary and known date. v2.5 can simply use a dated title. |

If there are **zero completed exports**, all eligible photos with complete history may match the filter. Suppress “forgotten” messaging and redundant gap cards. Offer a strong first book by time or place. If several photos have no reliable history, show the known matches only and a short qualification when the owner opens the filter. Never imply the table proves lifetime non-use.

## 7. Find books worth making

### 7.1 Generate a few distinct scopes

Build deterministic candidates per owner. Begin with the pilot rules below, version them and calibrate them against real, consented examples. These numbers limit **proactive suggestions**, never the size of a manual book. Operate on trusted local days. Treat each distinct visit as one opportunity so a camera burst cannot dominate.

| Family | Initial trigger and choice of visits | Promise and fallback |
|---|---|---|
| **Returning to a place** | At least three distinct visits to one canonical public place, spanning at least 90 days and two calendar months. Prefer separated years, different compositions and at least one strong visit at each end. Group by identity, never by chain name. | Show **Brighton Beach · 2017–2025**. Begin chronologically. Reject hundreds of near-identical daily stops with little visual change. Use representative highlights for a very dense place, with disclosed scope. |
| **Then & Now** | Two trustworthy captures at the same place at least 365 local calendar days apart, distinct provenance and a visually verified comparison. Seek a substantive parent book under this table’s other rules. Multiple independent pairs can form one paired retrospective. | Prefer one striking comparison inside a richer book. A single pair alone does not earn a full book card. Two independent verified facing pairs across four distinct visits can support a compact retrospective if print quality holds. Otherwise keep the place chronology or show nothing. |
| **Visits missing from exports** | At least three uncovered visits with unused photos in a coherent period or a recurring place, plus sufficient history to make the claim. Start with one month, quarter or contiguous run of up to 90 days. Reject unrelated leftovers. | **May 2023** with a line such as **5 visits not in an exported book**. Only show the claim on strict eligibility. If the history is uncertain, try a regular dated highlights book. |
| **Across the library** | Group by calendar year, at least six distinct visits, three places and three represented months. Start with the last complete well-represented year and the strongest older year. Also consider a compact period with at least four visits at two places across three days when a full year is too sparse. | **Highlights of 2024** or **April 2021**. Prefer dispersed dates and recognisably different places. A current incomplete year is **2026 so far**. No inferred trip, birthday or anniversary. If a stronger overlap wins, suppress this card. |

**Coherence test for a short period.** Generate month/quarter windows and time runs split at gaps over 14 days. Permit a run with at least three local days, or a concentrated series across two days with at least three distinct places and clear visual range. For a looser quarter require a repeated venue or a strong spread across its months, with a plain date title. The label must explain the connection by itself. Avoid chaining arbitrary gaps into a fabricated itinerary. A recurring place spanning years is coherent under its own family even without a short window.

**Density and fairness.** Start with every qualifying visit for a reasonably sized group. For an oversized candidate, form a separately named highlights scope before editing. Pilot cap 24 visits per highlights scope. Allocate by represented time bucket, then round-robin across place and date within buckets, retaining endpoints and any proposed pair. Use distinct opportunities and print fitness to break ties. If the result would overpromise the original scope, split into clearly dated alternatives or abstain. Do not show near-identical editions together. A person who deliberately selects more visits in the normal creation flow keeps every one.

**Examples of restraint.** Twelve hundred café shots on one day provide one visit. Two identically named branches provide two places. A photo from 2012 recently uploaded from a backup belongs in 2012. A library containing only one ordinary weekend can use the normal creation path. It does not need three suggestions. An all-unplaced library triggers no new questions.

### 7.2 Find an actual Then & Now spread

The product promise is **recognisably the same view on two dates**. A cosine similarity score cannot establish that. Use two increasingly expensive tests and a final check against printed crops.

1. **Prune by facts.** Select safe place buckets with adequate time separation. Choose up to four diverse printable representatives per visit, including good views of the setting even if the strongest portrait scored higher. Require distinct source families, credible local dates and eligible originals. Exclude variants, re-exports, scans with unreliable dates and screenshots when known. A copied image with altered EXIF is a hard negative.
2. **Retrieve cheaply.** Reuse `google/siglip2-base-patch16-224` features only when the deployed lock, space, dimension, preprocessing and input checksum match. For each anchor use exact cosine distance (`<=>`) against the same owner and place on other eligible days. Preserve time diversity, e.g. up to five neighbours per anchor, with earlier and later years represented. For dense places select a stratified sample of at most 64 visits per pass and rotate additional windows in deterministic background slices. Do not compare every library photo with every other one. An absent embedding simply removes this comparison opportunity.
3. **Verify the view locally.** For the most promising distinct pairs, evaluate normalised, orientation-corrected analysis images using a bounded feature-matching routine. Test mutual descriptor matches, ambiguity rejection, robust affine or homography fit with RANSAC, inlier count, inlier fraction, spatial spread across both images, reprojection error, scale, overlap and warp plausibility. Reject a fit supported only by a sign, logo, repeating windows, frame border or foreground face. If existing permitted subject regions exist, require useful background support outside them. Do not match people or identify them.
4. **Reject duplicates as well as lookalikes.** Require meaningful date separation and distinct capture provenance. Near-identical pixels, two edits of the same original, strongly inconsistent timing or ambiguous repeated textures are reasons to abstain. One low-texture beach or a rebuilt façade may produce no reliable fit. Preserve the broader story without a same-view claim.
5. **Calibrate the visual checks.** Label positive, borderline and difficult negative pairs per §12. Tune the retrieval cut, inlier support, spatial coverage, residuals and overlap on development owners. Fix a high-precision operating point before held-out evaluation. Compare global-only and global-plus-geometry. Keep thresholds versioned with feature code. Do not invent a “98% match” for customers.
6. **Constrain the editor.** Pass two logical keys and two anchor photo IDs as a proposed facing pair. For a single place with intervening years, an intentional opening comparison can be followed by the remaining visits in date order. Label both years visibly and state the order in the proposal. Each visit occurs once. Never reorder an existing book. If the editor only supports strict chronology, prefer chronologically adjacent compatible pairs until explicit ordering is supported.
7. **Verify the proof.** Require consecutive physical pages, older on the left and newer on the right, one visible anchor on each, correct separate memory IDs, readable dates, safe print resolution and comparable crops with the matched background still visible. Transform matched coordinates into the actual crop rectangles. Verify enough support remains in both. Exempt only this pair from the editorial repetition penalty. Prefer side-compatible real layouts over padding. Never force blank pages, distort or warp images, merge dates, or describe two consecutive right/left pages as facing.
8. **Preserve the result.** Revalidate after changes to size, map, cover, preceding layouts, order or page target. Offer a valid paired result when possible. When a deliberate change would separate them, preview that consequence in the existing Apply/Cancel flow with short copy such as **These photos will no longer face each other.**. Keep the original until confirmation, honour Undo and remove the pair claim if the user breaks it.

**Engineering boundary.** The supplied image service has an embedding path. Treat local keypoint verification as new work. Benchmark a pinned, isolated implementation such as an OpenCV worker operation with pixel, memory, CPU and timeout bounds. Store only the necessary pair verdict, quality summary, layout-compatible support and version stamps for the retention window. No new cloud endpoint, external photo transfer, unbounded feature store or transformed image in the book. If the verifier is unavailable or underperforming, disable paired claims independently. The rest of v2.5 remains useful.

### 7.3 Rank stories, then diversify the shelf

**Gate before scoring.** Reject unsafe, insufficient, stale, unprintable or unexplainable scopes. Match hidden subjects, accepted ideas, owner drafts and exports before expensive work. A duplicate cannot win by accumulating a high visual score. For each family retain a bounded number of distinct candidates, initially up to four. Evaluate at most two per family with the full editor per work slice. Continue later if all fail. Publish only fully validated proposals.

**Pilot scoring.** Use normalised 0–1 components and record the reason for each term for internal evaluation. Do not send scores to the customer.

| Weight | Factor | Measurement |
|---|---|---|
| 30 | Strength of the connection | Per-family evidence. Use visit separation and range for returns, verified overlap and time for pairs, strict coverage and temporal coherence for gaps, month/place coverage for retrospectives. Cap gains once credible. |
| 25 | Finished-book quality | v2.4 validated print and editorial metrics, normalised per visit and physical prominence. Penalise poor openings, repetition and weak crops. Raw total score would favour long books. |
| 20 | Freshness to this library | Fraction of confidently uncovered visits and unused selected asset families. Give each visit equal influence. A changed year label is not fresh content. |
| 15 | Range within the story | Temporal spread and visibly different moments relative to what is available. For a pairing, reward a stable background with distinct captures. Do not penalise the intended echo twice. |
| 10 | Value beyond an existing book | New date coverage, new juxtaposition, new interior material and distance from the most similar owner draft or export. A verified pair can add value when the individual images have been printed before. |

Omit unavailable optional terms and divide by available weight. No missing data can satisfy a hard gate. Avoid penalising new owners for lacking exports. Use a conservative provisional floor of 0.70 after normalisation. Review examples above and below each threshold. Leave the remaining slots empty when no idea qualifies.

For two candidates compute overlap as the maximum of visit Jaccard similarity, selected-photo-family Jaccard similarity and a containment check for near-subsets with the same promise. Use a separate rule for one theme being a subset of an annual book. Do not suppress a genuinely different retrospective merely for including two of the same days. A proposed pair and the same underlying place chronology compete for **one** slot. Prefer the verified pair when both pass and the companion pages remain strong.

```text
eligible = validated, current, unseen-or-still-active ideas with base >= 0.70
while slots remain and eligible is nonempty
    remove same-story variants and near-duplicates of selected or existing books
    adjusted = base - 0.30 * maxOverlapWithSelected  (zero for the first slot)
    winner = highest adjusted value, then existing visible idea, then stable logical key
    stop if adjusted < 0.65
    show winner and remove it from eligible
```

Start the near-duplicate gate at 0.80 visit or asset overlap with a matching promise and no substantive new material. Apply a family cap of one unless distinct subjects clearly justify more. Use the same deterministic policy on retry. Compare candidate scopes against existing books using permitted owner membership and occurrence summaries, never private content from shared-in books. A deliberate **Hide** is stronger than any score. A hidden idea blocks that story and closely related versions. A photo or place exclusion blocks the underlying material across unrelated stories too.

**Worked slate.** An owner has a verified beach comparison scoring 0.89, the same beach chronology at 0.86, a spring gap book at 0.81 and a year book at 0.79. Show the comparison. Remove the redundant chronology. At overlap 0.10 the gap book scores 0.78. The annual candidate at maximum overlap 0.55 now scores 0.625, below the adjusted floor. Show two cards. If the pair fails geometry, the beach chronology can win instead. These are illustrative scores.

**Stability.** Keep an eligible visible proposal stable for a pilot seven-day period. Apply an incumbent preference when alternatives differ only slightly. An explicit hide, revocation, unavailability, source correction, acceptance or invalidated claim bypasses the period immediately. New uploads may qualify a better proposal for the next refresh. Do not change an open preview underneath the owner or rotate cards on each page load.

## 8. Preview exactly what will be created

### 8.1 Compose without side effects

Add a domain adapter such as `readIdeaEditorialInputs(owner, scope, revision)`. Provide the real v2.4 editor with the eligible assets, trusted display titles and dates, sequence, safe default sections, current physical format, **Recommended** length and any pair constraints. Use stable logical visit keys, with a separate deterministic visual seed. Do not call a project read that repairs selections, marks activity or changes revision. Work only with approved cached analysis and supported map assets. Do not silently initiate a new billable service.

For the new project path, use the same safe defaults the owner will see in the real proof. Run the actual equivalents of `buildVisitOptions → enumerateVisitLayouts → reachableLengths → composeBook → validateBookPlan`. Use the actual geometry and strict print validation. A safe idea must preserve at least one interior photograph per included visit, existing effective 1–7 limits, stack rules, distinct picks, valid panorama halves, layout, crops, captions and approved labels. Collages contain one visit only. Reject proposals with unresolved hard print issues. For optional warnings preserve the ordinary disclosure at export.

Freeze the **selected** story membership plus any separately shown cover source, the exact logical order, required visuals, inclusion flags, permitted settings, crops and planned positions. Additional private candidates used to assess a visit never become unseen project members. If the owner later wants more photos, provide the normal explicit add-from-library path. This gives a newly accepted book a smaller pool for alternative edits. In the existing **Swap** picker, keep **All photos** reachable and prefilter to the same place-day when reliable. Label an external choice **Add and swap**. Preview the change, authorise the exact selected original, add only that asset and swap atomically. Cancel makes no membership change. Undo restores both the frame and prior membership where safe under current rights. Do not make the customer remember which upload holds an alternative. A future opt-in to bring all alternatives is outside v2.5.

**Replay against the final membership before showing a card.** A separately selected cover must come from an included visit, or it could introduce an extra memory on creation. Rebuild the v2.4 input fingerprint and reachable lengths using exactly the proposed member IDs. Validate the winning recipe with those inputs, including its normal Recommended-mode baseline. Show it only if the narrower replay produces the same proof and remains stable under the ordinary editor. Otherwise recompute a valid offer or abstain. Keep broad search dependencies separate from the final membership fingerprint.

Use the same counting helper as v2.4. A spread is two inside pages. A three-photo collage is one. Map and actual directory pages and any closing page count inside. The cover contributes only to exported page count. For example, seven visits occupying nine pages, two map pages, a two-page directory and a closing page give **14 inside pages** and **15 exported pages** with a cover. Verify the actual scene every time. A size choice and a length choice remain distinct.

### 8.2 A proposal is a recipe plus a proof

| Field group | Freeze or recheck |
|---|---|
| Identity | Opaque idea ID, owner, revision, logical story key, scope definition, family, creation time, expiry and ranking version. Keep one durable edition ID across refreshes, cache expiry and revisions. Separate it from the broader story suppression key. A later edition needs materially different coverage and a fresh overlap check. A new crop or policy version alone cannot produce a new edition. |
| Eligibility | Owner grant and suppression revision, relevant asset revisions, effective place-day keys, label permission, availability, coverage evidence, alias revision and usage watermark for claims. |
| Composition | Ordered logical visit keys, per-visit selected IDs, source versions, crops and frame order, pair anchors, title, captions, size, mode, section flags, expected counts, renderer, fonts, map and editor versions. |
| Evidence | Minimal factual explanation and comparison verdict. Keep sensitive inputs out. Store a private scene or a deterministic recipe sufficient to regenerate it plus a normalised proof digest. |
| Delivery | Owner-only authenticated route and short-lived media references with authorisation on each fetch. No public or shareable token, open graph image, private cache in a shared CDN or third-party analytics payload. |

Derive the visual digest after canonicalising project, memory and revision IDs into logical keys. Include visible text, page order, side, section roles, source content version, transforms, colour, bounds, crop, format, map artwork, font versions and geometry. Fix rounding to the renderer’s precision. Current `layout.ts` can use story identity when choosing text. A stable seed must survive the switch from synthetic keys to persisted UUIDs. A useful integration test deliberately changes every generated UUID and expects identical visible pages.

### 8.3 Commit exactly once

1. The client sends idea ID, expected revision, a server-issued proposal reference, idempotency key and opaque current occurrence. Derive the owner from the session. The server reads membership from the stored recipe. Reject client-controlled lists, title injection, stale signatures and cross-owner access. Validate the same authorisation and protections as ordinary project creation.
2. Perform expensive preparation before acquiring locks. In a short transaction lock the owner/edition acceptance key. Look up prior success and reauthorise access to its project before testing for preview expiry or charging. This recovers a lost response even after the preview has retired. Otherwise guard the current revision and recheck relevant versions under the same consistency boundary as removal and revocation. Use a unique owner plus logical idea acceptance constraint as well as request idempotency. Two devices with different keys must converge on one project.
3. If rights or contents changed, create nothing. Invalidate the old media. Resolve to a newly validated preview, or return safely to My books. If a real charge or entitlement is required, use the existing approval path before creation, bind it to the offer and recheck before commit. A preview never consumes a book allowance, credits or processing quota.
4. Refactor the common `createProjectInTransaction` path to take the proposed title, exact owner asset IDs and validated recipe. Retain hosted checks, auditing and legitimate notifications. Avoid `attachSourceBatch`, automatic future membership, `book_import_intent` and temporary selection IDs. Avoid the hard-coded “My photo book” default for this path. Recheck title-dependent layout if a collision would change visible text.
5. Establish the normal v2 membership and synchronous place-day grouping, map the logical keys one-to-one to real memories, apply v2.4’s plan as a **system** composition, and persist the proposed sequence and pair metadata. Preserve human pin semantics. Avoid separate transactions or duplicate auto-selection jobs during creation. Verify expected keys, grants, counts and the normalised digest against the real project proof before commit. On mismatch roll back project, allowance, events and acceptance together. No external irreversible effects before commit.
6. Commit the acceptance reference, project, counts and ordinary outbox effects atomically. Suppress other identical proposals. Retries or a lost HTTP response open the same project after checking access. An archived accepted book links to the archive with an explicit restore path. A deleted project cannot be silently recreated by an old retry.
7. Map the preview occurrence into its actual page and role and open that project. Guard `refreshAutomaticPicks`, grouping, late image analysis and editorial workers against blindly replacing the accepted system composition. Subsequent owner edits and v2.3 invalidations follow the ordinary v2.4 rules, with protected choices, stable revisions and Undo. Newly discovered visits never append themselves.

**Acceptance proof.** Render the preview, create the project, reload it, run pending workers, open it on a second device, export the untouched draft and compare every page. Check actual PDF/page-image content as well as counts and the normalised digest. Compare the accepted book’s exact frame navigation and the earlier export after a later edit. A “created” response alone does not pass.

## 9. Engineering work and operations

### 9.1 Additive persistence

Use the repository’s migration runner and existing types. The names here are suggestions. Reuse equivalents on the branch. Every identity, foreign key, uniqueness constraint, queue claim, read model and cache has an owner boundary. Never deduplicate content across accounts. Put authoritative preferences and acceptance records outside the disposable cache.

| Proposed record | Key and useful index | What it stores and how long |
|---|---|---|
| `discovery_preference` | Owner, consent and policy revision | Enabled state, permission basis and revocation fence. A missing required permission means off. Keep only the lawful preference history already supported by the account. |
| `discovery_exclusion` | Owner + kind + stable target, owner + local-day range | Hidden story identity, place, photo or range and reversible state. Minimise identifiers and remove them according to account and asset erasure rules. Never store a suppressed photo as a thumbnail. |
| `discovery_asset` / `discovery_visit` | Owner + asset, owner + place + day, owner + day | Rebuildable references, trusted facts, representative IDs, display policy and revisions. Prefer existing projections when possible. No raw GPS track, message, email, imported event title or copied original. |
| `snapshot_visit_attribution` / `export_photo_use` | Owner + snapshot + memory + asset where applicable, unique owner + snapshot + asset + role for use, reverse indexes on asset and authorised key | Internal attribution and occurrence facts with proof class, tied to retained snapshots. Respect existing scope, retention and cascades. Do not persist restricted historical mappings as owner-wide evidence. |
| `discovery_work` | Owner + affected key + work type, next-available/lease index | Coalesced desired revision, cause, attempt, lease, cursor and retry time. Reuse v2.3 scheduling if compatible. Never create one customer-visible task per candidate. |
| `book_idea` / `idea_dependency` | Owner + idea + revision, active visible rank, reverse indexes on relevant asset/visit/window/grant | Scope and proof from §8, state, expiry and dependencies. Keep at most the active slate plus bounded replacements. Retire unaccepted proof caches after 30 idle days as a pilot cap, immediately on safety invalidation. Delete inactive references in the cleanup job. |
| `idea_acceptance` | Unique owner + stable idea ID, owner + project, scoped request key | Minimal link for retry and resume. Use safe deletion semantics consistent with idempotency expiry. No dangling public link, retained image or resurrection after project deletion. |

Indexes on `export_job(owner,snapshot,project)` restricted to successful jobs and bounded owner/day lookups are candidates. Inspect existing indexes and query plans on realistic data first. The supplied migration set contains no HNSW or IVFFlat index on these features. Recheck on the target branch. Avoid adding a global nearest-neighbour index in the first release. Check all existing controllers, loaders, queues, support endpoints, caches and serialisers against the owner boundary.

### 9.2 Commands and invalidation

| Domain responsibility | Required behaviour |
|---|---|
| `listBookIdeas(session)` | Return at most three current, authorised outlines from cache. Never launch a model, create a project or scan the archive in the home request. |
| `readBookIdea(session, id, revision)` | Check scope, exclusions and current dependency guards before returning the scene. Do the same for every preview image and on tab restore. No secret in a query string. |
| `setDiscoveryPreference` / `excludeFromIdeas` / `restoreIdea` | Mutating authenticated commands with anti-forgery protection, validated owner-owned targets, idempotent writes, immediate invalidation and a revision. Restore re-evaluates eligibility from scratch. |
| `acceptBookIdea` | One owner-validated publication boundary per §8.3. Return normal project route and mapped occurrence, an existing acceptance, a safe replacement path, or the existing approval requirement. |
| `refreshDiscovery` | Worker only. Claim a dirty scope, read a consistent bounded snapshot, generate and validate candidates, then publish only if its lease and relevant versions remain current. Late workers cannot overwrite a newer decision. |

- **New or corrected photos.** Mark old and new visit keys, their place histories, calendar windows, nearby runs and dependent proposals. Apply v2.3 source changes even when a photo has never joined a project. Repeated identical imports are no-ops. Consolidate bulk changes after a short debounce. Checkpoint broad rebuilds and catch up from a durable change cursor.
- **New export.** Record success and a durable event in the same transaction. Invalidate negative claims as soon as success is visible. Recompute usage once per snapshot, then affected coverage and overlap. A failed export leaves negative status intact. Expiry of a download alone changes no usage state.
- **Access loss or changed safety.** Advance an owner or dependency fence in the authoritative write, reject stale reads synchronously, clear UI state on connected clients and revalidate when online again. Purge affected media, derived features and proposals. A worker eventually fixing the database is insufficient protection for a cached image. Prevent browser back-cache and service-worker leaks. Do not promise to retract a file someone already downloaded.
- **Project updates.** Create, edit, archive, delete and export can change overlap or retained history. Recompute only the relevant private summaries. Avoid loops from preview reads or publication of the proposals themselves. Preserve the v2.3 rules for existing shared or archived books.
- **Version changes.** A model, preprocessing or feature change invalidates only the features it can affect. A layout, font, map or editor version change requires fresh proof validation. Avoid model-specific IDs in hide keys. A policy change does not reset consent.
- **Failure isolation.** Use the existing worker transport and database retry patterns. Run at low priority behind uploads, placement, user edits and export. Apply per-owner fairness, bounded concurrency, timeouts, jittered retries and a private dead-letter path. On shutdown release or expire leases. No user action is required to restart discovery.

### 9.3 Budgets to measure

Start with 500 assets per projection page, up to 12 geometric checks per changed place per slice and up to eight full compositions per owner slice. Reuse earlier verified pairs and proofs when dependencies match. Give a single owner bounded CPU and database time before yielding. Avoid storing full-size photo copies. Keep rendered preview media short-lived. Measure actual storage and database writes before setting production retention. The user-facing price of discovery is zero.

Benchmark cold index creation, incremental imports, one-place hotspots and mass revocation on 523, 10,000 and 100,000 asset synthetic libraries. Log query plans, read amplification, peak memory, claims/second, queue delay, candidate counts and proof times. Proposed targets on a documented reference environment are p95 below 150 ms for a warm server-side shelf read, no more than 5% degradation to home or foreground p95, and an ordinary 100-photo update settled in under five minutes after upstream processing completes. Keep the shelf asynchronous if it misses. Prioritise revocation correctness over throughput. Record cold-start results separately. No published speed claims until measured.

## 10. Implementation sequence for Codex

Build one end-to-end place story early. Verify the actual creation, rendering and access boundaries before investing in more sophisticated discovery. Continue independent work when a prerequisite is missing. Keep incomplete paths behind operator-controlled release flags.

| Ticket | Deliverable and likely implementation area | Exit evidence |
|---|---|---|
| **25-00** Current-state audit | Read `AGENTS.md`, UX standards, role and route register, progress records and the actual v2.3/v2.4 source. Compare the supplied walkthrough against the current app. Map all consumers, print rules and feature flags. | A short observed/planned/missing matrix in `docs/7book-v2.5-progress.md`, baseline tests and screenshots, dependencies assigned to tickets. |
| **25-01** Export truth | New migration, snapshot-side attribution, success timestamp, owner joins, backfill, expiry/deletion and coverage query. Update `packages/domain/books.ts`, `packages/book/occurrences.ts` or compatible adapters and `apps/renderer/main.ts`. | History fixtures through expiry/retry and ambiguous legacy attribution, safe rerun and bounded backfill. |
| **25-02** Owner and exclusions | Preference, suppression, revocation guard, session checks and private media delivery. Integrate account removal, asset lifecycle, placement, consent and alias events. | No cross-account read/write or stale media. Queue cancellation and restore tested. |
| **25-03** Trusted visits | Project-free, paged library reads and place-day aggregation in `packages/domain`. Integrate existing v2.3 dependencies, worker and change cursor. | Incremental results equal full recomputation after imports, corrections, merge, split, removal and restart. |
| **25-04** First story | Pure TypeScript recurring-place generator, deterministic scope, basic novelty checks, reason codes and persisted candidate revision. | A real multi-year place produces one chronological candidate. Re-imports, same-day bursts, chains and single visits do not. |
| **25-05** Real preview | v2.4 adapter, stable seeds, normalised digest, owner-only proof and My books card behind the internal flag. | A read-only visit from home to proof and back with zero project, activity, quota or notification writes. |
| **25-06** First complete book | Transactional creation, exact asset membership, visit ordering, acceptance deduplication and worker protection. | First untouched preview matches a real reopened project and complete exported file, with one project and one entitlement event at most. |
| **25-07** Remaining discovery | Time and gap scopes, history-aware All photos filter, cross-family ranking, overlap suppression and deterministic updates. Add Your places links and exclusions. | Slate example, draft overlaps, noisy years, no history, few assets, hidden themes and two-device return paths pass. |
| **25-08** Then & Now | Feature retrieval, local verifier, evaluation corpus, paired selection and actual facing-page constraints in the shared editor. | Measured precision gate, hard negatives, reflow matrix, correct fallback without verifier. No identity inference. |
| **25-09** Full product pass | Real devices, accessibility, print/export comparison, account controls, performance, billing, retry, failure and legacy regression. | §11 evidence, production build and independent review. Record all blocked checks accurately. |
| **25-10** Pilot and release | Shadow comparison on permitted data, owner pilot, metrics, ablations, rollback exercise, documentation and operational support. | §12 decision by family. Unmet gates keep the affected feature dark. Do not declare the entire release complete while a required family is blocked. |

Safe parallel work includes 25-01 and 25-02, the pure generator on synthetic facts, and a verifier feasibility study. The critical path is safe owner facts → real chronological preview → exact draft and export → broader discovery → measured comparison quality. Do not let the optional image dependency block work on the rest.

## 11. Acceptance suite

### 11.1 Checks in the handoff

Run `node checks/check-discovery.mjs` from the unpacked bundle. The small synthetic oracle checks visit identity, usage, suppression, a pair predicate and the example shortlist. In that fixture the known legacy asset is the only possible source of uncertainty for the lake visit. The positive gap cases rely on a complete audit for the other cohorts. If the impact cannot be bounded in production, withhold the claim more broadly. Its booleans stand in for independently verified facts. It does not exercise PostgreSQL, measure computer vision, render a page or test the real application. Port the cases into repository integration tests and assert the same outputs against production functions. The following additional cases are mandatory.

| ID | Scenario | Pass condition |
|---|---|---|
| D01 | One photo in two books and an unbooked photo on the same day at the same place. Two branches share a name. | One canonical visit for the first set, a separate venue for the other branch. No project UUID or label used as the key. |
| D02 | UTC midnight, DST change, camera time conflict, manual date, explicit clear, a saved place and an unplaced photo. | Only trustworthy local dates qualify. Correction moves the photo once. A saved event without photos cannot create a visit. |
| D03 | Calendar before upload, after upload and after two books exist. Include library and book-only grants, a manual decision, cancellation and a new library-only photo. | Identical authorised end state in both orders. Narrow scope never helps a cross-library idea. Revocation removes dependent results without overwriting manual intent. |
| D04 | Copied original, edit, export re-import with a fake date, identical burst, weak singleton, old photo uploaded today. | No fake repeat visits or pairs. Uncertain dates and copies abstain. A valid old shot is grouped by capture day. |
| D05 | Two owners, shared project editor, shared-library recipient, guessed preview/media/accept URLs, disabled account and stale browser tab. | Deny every unauthorised read and write, including titles, counts and thumbnails. No appearance in shared payloads, reports or logs. |
| D06 | Draft, failed job, successful retry, expired download, archived project, >15 exports, duplicate success and two halves of a panorama. | Only successful retained scenes count. Deduplicated use survives expiry and archive. A fresh failure cannot demote an earlier success. |
| D07 | Photo on cover only, decorative map, unused alternate from covered visit, project-specific correction, unsupported old scene, deleted project. | Separate exact use and interior coverage. No false negative claim from incomplete history. Deletion respects retained scope. |
| D08 | Many annual visits, one dominant restaurant and repeated calendar entries. | A balanced scope, intelligible title, no imported-event inflation. All declared visits appear inside and none is used merely on a cover. |
| D09 | Same place over years, repeated architecture in a different branch, two edited copies, featureless beach, a large sign, same portrait against different backgrounds. | Only verified distinct captures with dispersed same-view support qualify. All other cases fall back or abstain. |
| D10 | Pair in every supported physical size, map on/off, cover on/off, changing directory length, odd preceding pages, one-per-page, Fit/Fill and Custom length. | Verify actual sides and both dates, or give a truthful fallback. No cross-day collage, blank padding, broken pin or silent loss on reflow. |
| D11 | Hide, Undo, hide again, rescan with a new cover, exclude a place, exclude a date, alias merge/split, opt out, restore. | Excluded content cannot return through a related proposal, alternate tile or direct link. An ordinary book stays untouched. |
| D12 | Two owner devices accept concurrently, lost HTTP response, worker retry, expired approval, entitlement exhausted, failed commit after project insert. | Exactly one project on success. Zero persistent side effects on failure. No double debit, notification, automatic batch membership or leaked draft. |
| D13 | Between preview and acceptance, remove an asset, revoke context, change a place, export elsewhere or update a renderer. | Relevant revisions invalidate the preview. No creation under changed terms. Unrelated activity does not force needless confirmation. |
| D14 | Preview → photo → Your places → Back → Make → reload → worker → export. Cancel an outside swap, then add and swap, test Undo, add a photo later, collage, pin, resize, undo and re-export. | Normalised scene matches before edits. Correct occurrence on return. New choices persist. Earlier export is unchanged. Sizes and counts match real files. |
| D15 | Project-only rights, hidden account, no photos, no exports, single visit, old-only library, all photos used, broken embeddings, map failure, worker outage. | Correct copy or no card. Core library, creation, editing and export remain usable. No forced recovery work or spurious billing. |
| D16 | Rebuild and incrementally replay events in different orders, crash mid-backfill, duplicate dispatch, cold cache, kill switch and rollback. | Equivalent facts and eligible scopes at a fixed policy and clock. Safe incumbent stability. No stale writes, duplicate projects or broken accepted books. |

### 11.2 Browser and print evidence

Use the actual branch’s `AGENTS.md` and `docs/ux/PRODUCT-STANDARD.md`, `PATTERNS.md`, `REGRESSIONS.md`, `REVIEW-TEMPLATE.md` and `ACCEPTANCE.md`. Carry forward v2.3 V01–V10 and v2.4 checks. Compare the existing walkthrough against the application side by side at 1440×900 and 390×844, with equivalent authorised fixture data. Add 768×1024, 1024×768, 1920×1080, 320 px reflow and both sides of the 800/801 navigation and 760/761 proof breakpoints. Run the core matrix in Chromium and representative Firefox and WebKit journeys. Verify keyboard operation, screen reader names, zoom, focus return, reduced motion, safe touch alternatives and loading/error recovery.

Capture the existing My books, new ideas section, pair proof, hidden state, return to All photos and Your places, real accepted proof, length change and actual PDF. Show resting, in-progress and committed states with traces for transitions. Check changes with deterministic geometry and image comparisons, a real page-order/count assertion, text bounds, panorama and crop alignment, orientation and strict proof warnings. Exercise counts 1 through 7, every saved format, all supported collages and long multilingual place names. Include deliberate negative controls for overlapping headers, wrong page order and wrong counts. Run the ordinary upload → proof → export flow unchanged.

Use the branch’s actual install, isolated migration, typecheck, unit/integration, proof, browser, production build and local production smoke commands. In the supplied root, inspect `npm run migrate`, `npm run typecheck`, `npm test`, `npm run proof` and `npm run build` before running against isolated fixtures. Validate real workers and renderer where required. Never run migrations against customer data for a test. Record command, environment, result, screenshot or trace and any unverified requirement. A new screenshot baseline or passing synthetic script cannot substitute for independent review. If the independent review cannot be run, record self-review and any pending approval under the existing standard.

## 12. Decide whether discovery is worth keeping

### 12.1 Evaluation before launch

1. **Build a benchmark.** Use synthetic libraries for scale and controlled, explicitly permitted owner libraries for relevance and visual matching. Split by owner and avoid leaking derivatives between development and holdout. Cover sparse phone archives, dense tourist sites, multi-year local routines, large repeated uploads, changing seasons, two venues with the same name, painful dates and incomplete export history. Do not present sensitive content just to run a test. Record exclusion tests with synthetic material.
2. **Compare alternatives.** With the same permissions and editor compare a simple recent-year book, a frequency-only place book, the full system without usage history and the full system without diversity reranking. Blind the order of examples. Ask “Which would you actually keep?” and “What, if anything, feels wrong?” Compare one, two and three visible ideas. Track how often the correct answer is none.
3. **Validate Then & Now independently.** Label both place/view validity and printed pair quality. Include hard negatives, identity lookalikes, copied files and ordinary same-place failures. Compare embedding-only ranking against the geometry stage. Track precision, recall on eligible positives and the proportion of libraries that ever qualify. Aim for ≥95% owner-confirmed correct displayed pairs, with a 95% Wilson lower bound ≥90% on at least 100 held-out displayed pairs from multiple owners. Also report per-owner results and owner-clustered uncertainty. If insufficient evidence, keep the paired feature in a controlled pilot. Never lower the threshold to populate the shelf.
4. **Measure usefulness end to end.** Observe at least 12 representative first-time and returning owners in a formative pilot. Track time spent reading, deciding, correcting, approving, resuming and exporting separately from background wait. Measure the proportion who find one idea worth keeping, how many visits/photos survive, unnecessary edits, dismissals and uncomfortable surprises. Compare against the same participants’ normal creation path with order counterbalanced. Treat small samples as directional.
5. **Record production outcomes privately.** Measure eligible owners → owners shown an idea → previewed → made a book → exported that book within 30 days. Count each owner and accepted project once. Exclude repeat clicks and export retries. Report abandonment, manual corrections, hidden ideas, opt-outs, repeated near-duplicates, queue cost and impact on ordinary books. No photo paths, content, place labels, precise dates, people, embeddings or raw source data in analytics. Honour analytics preferences and existing retention limits.

### 12.2 Ship gates and rollback

**Hard gates.** Zero known cross-owner or excluded-content exposures, false strict usage claims in the audited fixtures, silent changes on acceptance, double charges, missing promised visits and broken frozen exports. Every required journey has actual evidence or an explicit blocker. The normal creation path has no additional required interaction. Any privacy or billing failure stops the affected rollout immediately.

**Proposed product gates.** In the formative pilot, at least two thirds of eligible owners should identify one idea worth keeping. The full system should beat the strongest simple baseline on held-out owner preference, without a higher uncomfortable-resurfacing rate. Measure p90 active effort below ten minutes for both ordinary and idea-led creation. Report the sample size, uncertainty, exclusions and waiting time separately. Validate again on a larger cohort before making claims. Avoid optimising for preview clicks at the expense of finished books.

**Rollout order.** Run synthetic and isolated migration checks. Shadow the permitted candidate generation without rendering private cards to customers. Start with opted-in owners, return-place and chronological books, then activate the export-gap claim after reconciliation, and the paired treatment after its separate quality gate. Ramp by owner with review of failures, usefulness, speed and support feedback. No automatic outreach, project creation, purchases or mass permission expansion during rollout.

**Rollback.** Keep independent switches for discovery reads, generation, acceptance, strict history claims and paired views. On failure stop the affected writes, invalidate outstanding proposals and media, drain or fence leases and purge unsafe derived data. Leave accepted books as ordinary editable projects, preserve exclusions and retained exports, and keep manual creation available. Ensure the regular book renderer can still display a committed pair when discovery is disabled. Rebuild projections from authorised facts after repair. Rehearse this before launch.

## 13. Definition of done

The owner opens **My books**, recognises something worth keeping, previews it and makes a book whose first export matches what they saw. They can hide another idea without losing a single photo. A new Calendar import can improve future suggestions without being uploaded with a book. A revoked source stops contributing. A library with nothing strong to offer stays quiet.

Leave a concise implementation log, dependency map, migrations, replay and cleanup instructions, acceptance evidence by D01–D16, before/after UX comparisons, held-out results, performance measurements and rollout decision. Distinguish built, tested, unaudited and gated features. Keep the walkthrough, synthetic data and research materials out of the production build.
