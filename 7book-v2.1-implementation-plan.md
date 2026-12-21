# 7book v2.1 implementation plan

**Google Takeout context and combined place resolution**

This is an incremental release for the v2 branch already in development. Keep the original v2 plan, prompt, progress file and working changes intact. This document covers only the additional work. The state of the live v2 checkout has not been inspected here. Establish the actual baseline before editing.

**Instruction for a v2 run already in progress.** Continue the existing v2 work. Skip further implementation of live Google Calendar sync. Keep any working connection safe until the replacement passes the cutover tests in this plan. Preserve existing provider-independent Calendar matching code. All other v2 work continues under the original plan.

**Customer outcome.** A customer can add a second Takeout archive or phone Timeline file to an existing photo batch. 7book uses the extra clues to identify previously unresolved places, updates only the affected photos and refreshes the book automatically. No photo re-upload, Calendar login or new review queue is required.

## 1. Scope and handoff from v2

| V2 area | V2.1 instruction |
|---|---|
| Batch identity, photo preparation, metadata | Reuse. Extend archive classification to accept context-only files and retain coordinate provenance. |
| Canonical places and the photo-place command | Reuse the existing IDs, permission checks, manual locks, audit and undo. Context adapters may only supply evidence. |
| Place resolver | Extend candidate discovery before ranking. Keep the existing abstention and confidence rules. Add cross-source evidence, dependencies and targeted invalidation. |
| Live Calendar integration in the original plan, particularly §§3, 5.5, 6, 9 and 10 | Supersede the live connection, fetching and polling requirements with exported ICS and a controlled retirement of existing connections. Keep the time and event filters that still apply. |
| Background processing and privacy | Extend the existing worker, leases, input revisions and source permissions. Maintain upload quotes and approval boundaries. |
| Memories and books | Keep the existing place plus local day rule, editor, diverse picks, coverage checks and frozen exports. Only the normal v2 placement command may trigger membership changes. |
| Existing v2 migration, rollout and UX work | Leave ownership with v2. Add v2.1 migrations and tests only where needed. No repeat book conversion or redesign. |

### 1.1 Establish the real baseline

1. Read the current branch, pending changes, v2 implementation plan and progress record if present. Identify the actual ingest, evidence, placement, projection, queue, approval and export interfaces. Prefer the current symbols over illustrative names below.
2. Create or resume `docs/7book-v2.1-progress.md`. For each step in §5 record what already exists, the smallest required change, dependency, tests and outcome. Keep the v2 checklist separate. Do not count live Calendar polling as an outstanding v2.1 deliverable.
3. If v2 already handles a requirement, prove it with a test and reuse it. If it is mid-implementation, work against the agreed interface. A missing v2 dependency should hold only the work that uses it. Continue with independent import, parsing and test work. Do not create a second resolver, queue, memory writer or v2 replacement.
4. Keep additive changes reversible. Check the migration head immediately before adding SQL and again before integration. Never edit applied migrations or reserve a number from the original snapshot. Treat v2.1 as a feature release on the v2 pipeline. No independent book format or wholesale pipeline-version change is needed.
5. Record a baseline using a representative v2 photo-only batch with live Calendar disabled. Save placements, memberships, review counts, picks, rendered coverage and provider calls. This comparison must isolate the additional effect of imported context.

### 1.2 Release boundaries

Photos alone must still work. The supplied file is the source for personal Google context. Public venue lookup and authorised vision processing follow v2 policy. Personal archive contents stay within the scope the owner chose. Keep an existing user's saved places and frozen exports intact. Add optional controls only within the current upload and upload-details surfaces.

## 2. Which Google exports should 7book accept?

**Recommended selection for a new export.** Start with Google Photos, Timeline, Calendar, Purchases & Reservations, Saved and Maps (your places). Include My Maps if you create maps with pins or layers. Maps itself is helpful for personal labels. Offer My Activity restricted to Maps as an explicit extra. If Photos has already been imported, accept a second export containing only context. No need to upload the photo library again.

The order below is an engineering recommendation. Measure actual value against labelled batches. Google’s Data Portability API references are useful parser hints. A user’s Takeout archive can differ in file names, structure, entitlement, versions and completeness. Detect records from the supplied data. Never assume a selected product contains the expected records.

| Product | Useful facts when present | Decision rule |
|---|---|---|
| **Google Photos** | Original EXIF, Takeout capture timestamps, sidecar coordinates, image text, variants, album titles and descriptions where permitted | Keep coordinate sources separate. Prefer original capture evidence. A user-added label can help identify a venue. Do not count a duplicate EXIF value as another observation. Album names provide context only. |
| **Timeline** | A device’s stop intervals, candidate places, accuracy, movement and track points | Match a compatible camera and capture time to a stop. A trace passing a venue supports movement through an area. Require stronger evidence to claim a visit. |
| **Calendar** | Timed occurrences, named venues, site or address, time zone | Parse exported iCalendar files. Keep competing events until joined with other clues. A schedule gives intent. |
| **Purchases & Reservations** | Merchant, reserved interval, branch address, cancellation | Import reservation records only. Use service time, ignore order creation time. Exclude cancellations. A reservation can be missed or cancelled outside the recorded system. |
| **Saved** | Personal Maps lists, saved place names, place links and limited location notes | A useful shortlist for a specific area. Filter out unrelated saved media and web pages. A saved restaurant is a possibility. |
| **Maps (your places)** | Starred places, review locations, names, addresses and coordinates | Recover precise location candidates when names are vague. Star and review dates are contribution times. Ignore draft/review bodies and ratings. |
| **My Maps** | User-authored maps, layers, placemarks, points, lines and areas | Link a map pin to a name or alias, intersect a site outline with a stop. A planned route is weak context. Layer order does not imply actual travel. |
| **Maps** | Labelled or pinned places and aliases | Resolve names like “Nan’s” locally when the owner permits it. Never automatically expose private labels or home coordinates in public maps, shared views or print. |
| **My Activity → Maps only** | Time of a directions request, search or map view, destination text and sometimes a map link | Explicit opt-in only. A request for directions shortly before a stop can help identify the branch. Viewport centres and search times do not establish arrival. |

Implement the first four early, then the four map/list adapters. Implement Maps activity behind separate opt-in. All context products are optional for the customer. The normal photo-only path must still work.

**Defer initially.** Google Wallet event passes may provide venue/time clues for ticketed events. A boarding pass helps identify an itinerary but says little about individual airport shops. Consider a narrow local parser later, excluding codes, identity details and payments. Consider user-selected Google Earth projects or a manually supplied itinerary file only if pilots show a gap. For Google-contributed venue media, an exact match between an uploaded photo and a contribution explicitly linked to a venue could be valuable. Validate the linkage in real samples first.

**Skip by default.** Do not import whole Mail, Drive, Chrome, Chat, Keep, Contacts, Google Pay, Home, Nest, other My Activity, Search history or unrelated products. Most have a high privacy cost for limited additional evidence. An archive containing these products must remain usable without indexing them, ingesting unrelated pictures or asking the user to sort its contents.

### 2.1 Timeline needs a file fallback

Google documents device-based Timeline and direct phone exports. The Takeout product name alone cannot establish that usable history exists. Inspect actual interval and point records. A settings-only file, encrypted backup descriptor, unsupported format, or an export covering the wrong year yields no evidence for the affected dates.

- Accept recognised Takeout Timeline records, earlier location-history exports and standalone phone exports. Test representative interval-based and point-based variants before declaring support. Distinguish paths, candidate visits, raw samples and user edits. Log the recognised format and supported date coverage without logging the coordinates.
- Android users can export through Settings → Location → Location services → Timeline → Export Timeline data. On iPhone or iPad, use Google Maps → profile → Settings → Location & Privacy → Export Timeline data. Accept the file beside the Takeout ZIPs.
- Only offer this route when it could help. Example copy, “Timeline has no visits for these dates. You can add an export from your phone.” Missing Timeline is never a failed photo import. Show dates with usable overlapping records, including gaps.
- Keep tracks separate by device or file origin. The account holder, another photographer and the subject of a photo may be in different places. Test camera compatibility using independent geotagged frames, known offsets and motion consistency. If identity is unclear, limit the track to candidate generation.

### 2.2 Source references for parser development

Use [Google’s export instructions](https://support.google.com/accounts/answer/3024190?hl=en), [photo locations](https://support.google.com/photos/answer/6153599?hl=en), [Timeline for Android](https://support.google.com/maps/answer/6258979?hl=en&co=GENIE.Platform%3DAndroid), [Timeline for iOS](https://support.google.com/maps/answer/6258979?hl=en&co=GENIE.Platform%3DiOS), [Calendar contents](https://support.google.com/calendar/answer/10041132?hl=en), [iCalendar](https://datatracker.ietf.org/doc/html/rfc5545), [saved lists](https://support.google.com/maps/answer/7280933?hl=en) and [My Maps exports](https://support.google.com/mymaps/answer/3109452?hl=en).

Google’s separate schema references cover [Reservations](https://developers.google.com/data-portability/schema-reference/my_orders), [Saved](https://developers.google.com/data-portability/schema-reference/save), [stars and reviews](https://developers.google.com/data-portability/schema-reference/local_actions), [My Maps](https://developers.google.com/data-portability/schema-reference/mymaps), [Maps pins](https://developers.google.com/data-portability/schema-reference/maps) and [Maps activity](https://developers.google.com/data-portability/schema-reference/my_activity). Keep small sanitised fixtures for each actually encountered export shape. Document unverified formats.

## 3. Import context and migrate Calendar

**Check these earlier constraints against the current branch.** In the pre-v2 snapshot, `packages/domain/photo-archive.ts` treats entries as photos or small JSON/XMP sidecars. `photo-ingestion.ts` can exclude a pre-approval archive when it has no photo hashes. `metadata.ts:parseSidecar` collapses the two Google coordinate fields. `google-calendar-places.ts:matchCalendarPhoto` can drop competing events before the rest of the evidence is available. These are distinct changes needed for context-only exports.

### 3.1 Import flow

1. During archive inspection classify recognised products by path hints plus file shape. Use a shared classifier for preflight and extraction, with support for standalone files and split archives. Distinguish photo, photo sidecar, optional context, unsupported and unrelated content. In a Takeout bundle, only eligible Google Photos originals enter the book pipeline. Keep existing ordinary photo ZIP behaviour. Skip unrelated images, attachments and thumbnails.
2. Offer a single clear choice in the existing upload flow to include detected context, showing products and scope. Keep sensitive options such as Maps activity separate and off by default. Default to the chosen batch or book. Permit owner-library reuse only when selected. Add context later from the same upload control. Context-only success must never create an empty book, trigger a photo assessment quote or emit an archive failure. An unsupported archive is a distinct outcome.
3. Validate before activation. Keep the current path, size, entry-count, checksum, nesting and expansion protections. Stream large Timeline files separately from the small sidecar parser. Enforce limits across nested KMZ content, disable XML external entities and remote resources, ignore scripts, avoid following arbitrary embedded URLs and never execute spreadsheet formulas. Test malformed archives without weakening photo import protections.
4. Recognise supported calendar ICS, Timeline JSON and historical variants, reservation JSON, Saved CSV, place GeoJSON, alias JSON, KML/KMZ, selected map-layer CSV and Maps-only activity JSON or inert HTML. Validate required fields, units, coordinate order, time precision, sentinel values and schema version. Support detected variants incrementally. Report unsupported files honestly. Never silently convert an unknown structure into positive evidence.
5. Import idempotently by logical source and stable record ID or scoped fingerprint. For re-exports, distinguish a correction from a second event. Preserve old records outside the new coverage. Missing data in a partial ZIP is not a deletion. Activate validated source revisions atomically, cancel stale work, and allow removal of one context source. A removed v2.1 source retracts its evidence. Reassess dependent automatic draft placements, preserve explicit corrections and leave frozen exports intact.
6. Keep raw archives transient within the ingestion process. Prefer client-side filtering when practical. Do not retain unrelated files, event descriptions, attendee lists, payment details, pass codes or general activity history. Restrict context records to the owner and authorised scope. Exclude them from shared book responses, exports, prompts, telemetry and shared provider caches. Use local joins first. Never forward personal archive content to an external provider by default. Follow existing account deletion and consent controls.

### 3.2 Calendar migration

Replace the live Calendar feed with Takeout iCalendar snapshots. A standalone ICS uses the same parser. No background sync, Calendar sign-in or API key is required. A newer export is needed to see changes after the snapshot. Calendar is optional and the resolver continues without it.

- Use a standards-aware iCalendar parser. Expand recurrences only over relevant photo intervals, with limits. Respect `UID`, `RECURRENCE-ID`, `SEQUENCE`, `DTSTAMP`, `RRULE`, `RDATE`, `EXDATE`, moved instances, time zones, floating local times, cancelled and declined entries. Avoid interpreting all-day plans, virtual meetings or missing event locations as exact venues.
- Retain the useful filters and corroboration logic in `calendar-place-evidence.ts`. Return all compatible occurrences and branches instead of requiring one early winner. Derive a minimal category or venue fragment locally. When photos arrive later, expand permitted recurrence facts for those dates.
- Retire the Calendar connection UI, start/callback endpoints, polling loop, token refresh, scheduled writes and obsolete activity copy. Preserve previously saved book places and audit existing provenance first. Use the shared-project protection in `google-calendar.ts:disconnectGoogleCalendar`. Retire Calendar-specific secrets safely without revoking unrelated Drive or Photos access. Test old clients, cached work and mixed v1/v2 accounts. No new live Calendar requests after cutover.
- Keep the existing authorised public place and optional vision integrations. File-only applies to personal Google context. Do not silently reintroduce Google account connectivity for this feature.

### 3.3 Reuse selective vision

- Use `venueText` and existing observations first. For an ambiguous group choose a small number of informative frames such as an entrance, sign and interior. Start with up to three independent frames. Use the existing `photo-context-suggestion` route only within the approved privacy and spending policy. Require candidate IDs, an evidence category and an explicit “none” option. Keep the sign transcription separate from candidate validation to avoid leading the model.
- Offer a representative image to a model only when the result could change a decision. Cache by authorised scope, image checksums, candidate set and model/prompt version. Never send private notes, raw event titles, attendees or the full schedule. Keep the photographed subject separate from the photographer's location.
- Keep source-specific limits, attribution and privacy controls in the adapters. No new billable activity from migration, retries or reopening a book.

## 4. Join partial clues before selecting a venue

This is the central change to the resolver. A source adapter provides observations and uncertainty. It has no authority to discard an ambiguous name, choose one venue for a photo or write an assignment. A useful result may exist only after combining fields from different sources.

**Worked example with fictional venue IDs.** Twelve untagged photos span 12:12–12:44. The camera clock is reliable. Timeline puts the matching phone inside a market for 50 minutes. The footprint contains six businesses. One photo shows the entrance sign for a bakery with three branches. The name is unreadable in the other photos.

| Input available | Candidate set or meaning | Action |
|---|---|---|
| Timeline only | Market tenants A, B, C, D, E, F | Area known. Exact venue unresolved. |
| Visual sign only | Branches C, G, H | Brand known. Branch unresolved. |
| Both | C is the one supported branch inside the stop | Test the match against alternatives, timestamp alignment, source reliability and whether the photo shows the premises. |
| Calendar says “Lunch at the market” | Compatible with all tenants | Adds context without distinguishing C. |
| Saved contains C and E | Both considered | Personal interest cannot settle the decision by itself. |
| A later photo has an incompatible shopfront | Possible change of venue inside the same market | Split the evidence window and reassess that frame and its neighbours. |

A confident match to C can support the coherent group. A takeaway bag bearing C’s logo in a different restaurant would be weak evidence. Keep an unknown alternative even when the candidate intersection has one result. The directory may be incomplete. Never relabel every photo at the market based on one sign.

**A second case needs a combined search.** A Calendar entry contains a shortened venue name, a reservation has only a street address, and an arrival photo shows a partial name. Each source can return zero exact matches. Combine the timed address with the partial name to search the local index again. Validate the result against an independent signal of presence, such as the entrance image. A system that only intersects final per-source results would miss this case entirely.

### 4.1 Candidate discovery and ranking

1. **Align time.** Keep a range of plausible capture instants, time zone and precision. For each device, estimate a clock offset only with several consistent independent alignment points. Keep the original timestamp. Do not tune a camera clock to make a preferred booking fit. Never treat a date-only value as midnight. Preserve alternative times at daylight-saving boundaries.
2. **Form temporary evidence windows.** Segment a photographer's photos by time, movement, camera cluster, burst, variant, scene change and incompatible anchors. Join overlapping stops, timed events, bookings and earlier directions with configurable tolerances. Long transit, a distant device and a different photographer weaken or exclude an association. Untimed saved lists join by name and area. Windows are temporary and cannot create memories.
3. **Generate the union of candidates.** Collect nearby places, containing sites, private aliases, geocoded event and reservation locations, textual matches, saved pins and earlier verified stops. Preserve ambiguous names, unresolved addresses and alternatives in each source. Maintain separate candidates for a venue, its parent site and its branches.
4. **Search again using combinations.** Join compatible fragments such as sign + stop area, booking address + event title, or saved alias + map point. Search within the inferred area using the local public index and authorised private aliases. Build the list before ranking or pruning. Bound joins by time, region and indexed text. Retain diversity per source and allow “none of these”. Never compare every record in an account to every photo.
5. **Link repeated observations.** A booking mirrored into Calendar and a ticket describes one plan. EXIF duplicated in JSON, visual readings of one frame, copies of a ZIP and variants from a burst may reflect one observation. Track shared origins. If two records describe the same event, use complementary fields from both while counting their overlapping support once. A cancelled reservation removes support from its stale Calendar duplicate. It does not rule out an independently documented visit.
6. **Test distinct questions.** Was this photographer plausibly present at that time? Which exact venue or branch fits? Does this individual photo belong to this stop? Look for contrary evidence at each level. Treat saved, searched, planned and observed as different facts. Do not require exactly two sources. One reliable explicit correction is sufficient. Ten copies of a booking cannot prove attendance.
7. **Score combinations.** Implement explicit, testable rules first. Per candidate, use the strongest independent observations of presence, identity, time and continuity. Add specific interactions such as an independently observed name matching a unique branch inside the stop. Deduct contradictions. Reject physically incompatible candidates. Require adequate support and a margin above the runner-up including unknown. An unreliable point is not a hard veto. Keep reasons and rule version. Learn weights only when independently labelled evidence supports calibration.
8. **Write once.** Apply the winning decision through the shared photo-place command only for compatible photos. Retain ambiguous groups for one optional decision. When a later import adds an address or a sign, rerun the affected window from all current evidence. Do not promote its own prior guess to a new anchor.

| Pattern | Initial policy to test |
|---|---|
| Reliable matched-device stop + distinctive entrance text identifying one branch | Eligible for automatic placement after validation. |
| Timed booking + matching Calendar invite + same ticket, no supporting photo or location | One planned visit. No automatic assignment. |
| Saved café + nearby directions + generic meal | Candidate only. A generic meal provides little identifying evidence. |
| Trusted original plus compatible edited version | Inherit with origin reference and conflict checks. |
| Two plausible branches or a drive past the planned destination | Abstain from the business. Seek later evidence or offer one group if useful. |
| Person took the photo elsewhere while their phone stayed at a hotel | Downweight or reject that device association. Respect the camera evidence. |

### 4.2 Storage and invalidation

Use the existing PostgreSQL database and single resolver. A separate graph database is unnecessary. Suggested records follow.

- `context_import` holds owner, allowed scope, source, file fingerprint, parser version, import state, snapshot date if known, observed date coverage and removal revision. Link multiple archive parts to a logical source without making them a book batch.
- `context_observation` holds a source-local key, source revision, type, time bounds, zone/precision, optional geometry and radius, minimal venue fragments, pseudonymous device, status, provenance and origin group. Keep only fields needed for this purpose. Index owner plus time overlap, geographic cell and normalised venue terms. Separate timeless place hints from timed visits.
- `decision_evidence` links the relevant observations to a placement or unresolved group. Keep contribution type, dependency and contradiction reason. Use reverse references for removal and changes. New records must also find previously unresolved windows by time, location or name, even if no prior link exists.
- Use a versioned window fingerprint of the effective photo inputs, scoped observations, its matching policy and place data release. Coalesce changed windows. Rerun after deletion, a corrected date or a newly imported map. Never invalidate the entire library for one changed booking. Protect explicit assignments, manual clears and original files.

## 5. Delivery order and cutover

These are the v2.1 work items. They do not restart the eight steps of v2.

| ID | Change | Exit check |
|---|---|---|
| 21-01 | Map the v2 interfaces, identify overlap, baseline photo-only behaviour and introduce the context feature switch. | Every changed area has a current code owner or entry point, a test and a dependency status. |
| 21-02 | Add the shared archive classifier, scoped observations and source revisions. Integrate with existing upload validation and billing. | Context-only and mixed imports succeed. Adding context to an existing batch causes no photo re-upload, reassessment charge or unrelated media import. |
| 21-03 | Extend Photos sidecars. Add standalone phone Timeline and Takeout Timeline, ICS and reservation adapters. | Time zones, incomplete tracks, repeated exports and cancellations pass. Local Calendar processing works with all live Calendar network calls disabled. |
| 21-04 | Add Saved, Maps (your places), My Maps, Maps aliases and separately authorised Maps activity parsers. | Each source emits typed, scoped observations. Private aliases and unwanted Google products remain isolated. |
| 21-05 | Extend v2 candidate retrieval, combined lookup, evidence lineage and selective scoring. Run in comparison mode before enabling writes. | The two worked examples in §4 pass. Import order does not affect the result. Duplicate evidence cannot raise confidence. |
| 21-06 | Connect the existing placement command and dirty-window scheduler. Integrate late import, correction, removal, source coverage and optional grouped review into existing screens. | A late import updates only relevant memories. Drag, explicit clear, undo, stale-job protection and frozen exports still work. |
| 21-07 | Rehearse Calendar cutover, rollback, privacy, scale, browser and evaluation checks. Prepare the rollout switch. | The replacement passes §6, unrelated Google connections still work, and no live Calendar call occurs after cutover. Report unverified rollout separately. |

### 5.1 Existing Calendar users

- **If live Calendar work has not started**, skip that implementation and go directly to the file adapter. Check for an inherited v1 integration before concluding that no retirement work is needed.
- **If an integration exists**, retain its useful event filters and verification tests. Compare ICS results using isolated fixtures. Do not count the same event twice during transition. Before cutover, inventory saved results and preserve explicit decisions. Introduce no new Calendar sign-ins for v2.1.
- **At authorised cutover**, disable the live producer, reject or drain pending work and invalidate outstanding leases before removing connection entry points. Confirm zero new Calendar traffic after restart. Retire Calendar-specific credentials using the existing shared-project protections. Preserve Drive and Photos grants. Show a short explanation that future changes require another export.
- **Rollback** disables new context-derived writes, keeps photo-only v2 operational and leaves the account disconnected from live Calendar. Restore affected automatic changes only when the current revision still matches. Rebuild affected keys through v2. Do not undo later manual corrections, re-enable retired OAuth access or restore deleted private data.

### 5.2 UI and privacy checks

Include a short upload result showing detected context sources, dates with coverage, skipped formats and the number of additional photos placed. Separate new placements from changes to previous automatic matches. Allow a source to be removed within its selected scope. Show only the normal v2 grouped exceptions. Keep upload context out of the printed map, shared activity, reviewer views and logs. A draft may display a permitted public venue label without revealing the private evidence that identified it.

## 6. Required tests and release evidence

Add a repeatable fixture runner in `evals/v2-1-context.ts` and an adapter test suite. Exercise the real pipeline and verify these results at the assignment, memory and rendered-page layers.

| Input or action | Required result |
|---|---|
| Market stop alone, entrance name alone, then both | Each single-source run abstains from selecting a business. Together they find C under the validated rule. Reverse import order and obtain the same result. |
| Replace the sign with branding on a takeaway bag, or add another plausible branch | Abstain from selecting a business. Keep genuinely ambiguous photos in one optional group where appropriate. |
| Name and address fragments with no standalone exact match | A combined lookup retrieves the right candidate. Check that attendance still needs support. |
| Calendar, booking and ticket all generated from one plan | Count one planned event. No automatic visit, including after repeated imports. A stale copy cannot revive a cancelled booking. Use a synthetic ticket observation for this test. Wallet ingestion is deferred. |
| Timeline settings only, incomplete year, wrong person's device or passing vehicle | Zero invented visits. A matching device export later triggers only relevant windows. |
| Standard ICS recurrence with a moved instance, cancellation, all-day item, floating time and daylight-saving boundary | Correct occurrence only. No live Calendar API calls or new sign-in, including after restart. |
| Mixed archive, split files, context-only archive, unrelated images and malformed entries | No unrelated photos, extra charges or lost supported photos. Accurate counts and graceful unsupported-file handling. |
| Add, duplicate, update and remove a snapshot while a job is running | No stale write, lost explicit edit, duplicate memory or private evidence visible to another book or account. Frozen exports remain identical. |
| Saved list, stars, review and My Maps all point to one business with no photo or visit evidence | No assigned place until supported. A review date cannot create a capture day. |

Measure photos alone, each extra source alone with photos, useful pairs and all sources together. Then remove one source at a time. Count additional correct placements, wrong placements, unresolved visits, grouped interventions and spend per 1,000 photos. Report separately for dense venues, missing GPS and incomplete tracks. Include the share of cases where only a combination worked. Never improve apparent accuracy by hiding abstentions or testing only users who corrected errors.

### 6.1 V2 regression gates

- With no context files, replay the baseline from §1.1. Verify unchanged assignments, place-day membership, review burden, selections and rendered coverage on fixed inputs. Account explicitly for intended removal of live Calendar in comparisons with older deployments.
- Start with a real v2 fixture book, including a correction, manual clear, pinned frame, crop, exclusion and export. Add a context-only ZIP with the browser closed. Verify a new place appears where supported, other memories keep their IDs and edits, and the original export remains unchanged.
- Test across two owners, two books sharing an asset and a collaborator. Confirm context never leaks across scopes. Check cancellation, duplicate import, worker interruption, stale commits, source deletion and account deletion.
- Run the existing typecheck, test and build scripts, relevant upload, Calendar, resolver, worker, book and sharing evals, and the repository's browser checks for changed screens. Inspect upload, removal, keyboard, touch, errors and the actual preview and export. Verify one end-to-end run with real parser inputs where authorised. Separate fixture coverage from verified Google export variants.
- Compare against v2 with the same independent labels and photo batches. Report correct automatic coverage, precision, errors, abstentions, grouped interventions, time and cost. Keep the original v2 quality targets as evaluation goals until measured. Disable an unreliable evidence rule without disabling v2.

**Completion evidence.** Report each 21-01 to 21-07 item with changed files, test commands and results, reused v2 work, blockers and rollout status. A missing v2 interface, unavailable service, untested export variant or pending production approval must remain visible. The feature can be implemented and tested locally while production cutover remains pending.
