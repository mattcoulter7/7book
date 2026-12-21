# Historical regression register

These come from the actual 7book discussion and screenshots, not guessed source-code causes. Preserve as regression cases whenever applicable; record new failures here once reproduced. Do not change the rule to excuse a failed test.

| ID | Reported failure | Required observable outcome |
|---|---|---|
| UX-001 | Date heading overlaps preceding/next photo; sparse days leave enormous blanks | Normal-flow/measured rows, no intersecting headings/tiles at every viewport; compact packing |
| UX-002 | Header says 0 photos while gallery has photos | Counts and visible membership agree, including after refresh and pending uploads |
| UX-003 | Plus button used for photo selection | Familiar check circle; no ambiguity with add-to-book |
| UX-004 | Individual checkbox clicking and scattered controls | Additive shift ranges, date group select, contextual bulk actions, touch alternative |
| UX-005 | Clicking image exposes a whole inspector panel | Photo-first lightbox with minimal contextual actions |
| UX-006 | Activity occupies sidebar button | Nonmodal floating overlay when activity exists; persistence and discoverable history |
| UX-007 | Processing jumps 0→30→75 and stalls | Truthful stages/counts or indeterminate progress, no invented timer percent |
| UX-008 | Separate save note, save picks, check text fit, bottom Memory Story form | Inline autosave; thought cloud in header; automatic validation and regeneration |
| UX-009 | Focal point coordinate sliders | Automatic crop; no numeric/sliders in ordinary UX |
| UX-010 | Compact/Expanded and Earlier/Later permanent text buttons | One stateful toggle; live reorder; accessible alternative only contextually |
| UX-011 | Move-here boxes / assignment dropdowns | Drag preview and neighbors slide before drop; transient new-memory insertion |
| UX-012 | Scroll arrows despite no overflow | Show only available direction, keyboard/touch path |
| UX-013 | Missing metadata/file name dominates grid | Small status glyphs, details on demand; calendar/map picking |
| UX-014 | Profile navigation loses sidebar | Persistent shell and bottom profile menu |
| UX-015 | Unrated and unsorted photos look excluded | Only confirmed non-picks subdued; processing and selection distinct |
| UX-016 | Ratings cluster around 7/10 | Calibrated ranking evaluated on representative dataset; no fabricated spread |
| UX-017 | World map for Melbourne book | Auto frame real region and pins, handle missing coordinates honestly |
| UX-018 | Date/title overlap in book proof | Shared typography layout with measured text and print bounds |
| UX-019 | Manual retry/rating request for normal ingestion | Automatic authorized work and retry; terminal actionable state only |
| UX-020 | Forms instead of direct manipulation, overly sparse or cluttered UI | Review control inventory, remove redundant chrome, photo-first interaction |
| UX-021 | Build passed despite visibly broken layout | Browser evidence, geometry checks and reviewed screenshots required |
| UX-022 | Shift-clicking the first and last date checks selected only the two endpoint days in the book gallery | Select the endpoint days and every visible day between them in either direction. Reproduce with the three-date Wave 4 fixture |
| UX-023 | Dragging from the cover to the closing page in an empty book collapsed the preview during the turn at 390 CSS px | Keep the book surface at the same dimensions throughout the drag. Verify the pointer settles to the next page and the controls remain visible |
| UX-024 | On a 390 CSS px book page, Tab skipped the open profile menu. The photo-removal confirmation kept focus behind the panel or lost it after a rejected request | Tab enters the profile menu. The confirmation receives focus on open and on error. Escape closes the active disclosure and returns focus. Exercise the keyboard paths in `evals/ux-hardening.ts` |
| UX-025 | After a failed autosave, reloading a memory showed its recovered title but left the draft unsaved | Resume saving after reload or reconnect. Keep local text when there is a newer saved version and ask which version to keep. Exercise request failure, reload and a second edit in `evals/ux-hardening.ts` |
| UX-026 | Opening the book library could leave two active selection toolbars. A late response could open the library after Escape | Show one active gallery. Preserve the book’s selection when the library closes and ignore canceled responses. Check the 390 CSS px picker in `evals/ux-hardening.ts` |
| UX-027 | A failed photo could disappear from Activity when all work stopped. An interrupted transfer could still appear to be uploading | Recent failures remain discoverable. Count transfers in progress and show interrupted transfers with their actual state. Check the failed-stage and interrupted-upload fixtures in `evals/ux-hardening.ts` |
| UX-028 | The floating Activity button overlapped the editable memory title at 320 CSS px | Reserve a consistent bottom band for Activity and keep focused workspace controls above it. Check the narrow thought cloud in `evals/wave31.ts` |
| UX-029 | A failed export said to try again without offering a way to retry that export | Offer a contextual retry for a terminal failure. Verify it reuses the same job and snapshot after reload in `evals/ux-hardening.ts` |
| UX-030 | The place picker had a provider switch, a search button, a coordinate form and a separate address lookup | Provide one map and a typed place picker. Enter drops the pin and a map click looks up the address automatically. Test lookup, a missing match and map unavailability in `evals/v050-google-maps.ts` |
| UX-031 | Shift-select stopped at the edge of a memory | Shift extends through visible rows across memories. The move preview shows the complete batch. Exercise both directions, collapsed trips, cancellation and persistence |
| UX-032 | Cover choices and print warnings were filenames | Show thumbnails. A print warning opens the affected photo in its memory. Verify the link targets and cover selection after a reload in `evals/v060-review.ts` |
| UX-033 | Sharing required an exact email and used several access buttons | Search profiles inline and use one access dropdown. Disambiguate duplicate names before granting access. Verify a grant, role change and revocation |
| UX-034 | A reviewed location could be used before the owner accepted the suggestion | Keep candidates separate from capture metadata. Only apply the shown candidate. Test rejection, the next suggestion and persisted values in `evals/v060-review.ts` and `evals/v050-calendar.ts` |
| UX-035 | Every memory occupied two pages, and the memory heading took space from the photos | Paginate by photo count and assessment. Keep pages exclusive to one memory, verify edge-to-edge photos and small place captions, and navigate both memories when a facing spread contains two |
| UX-036 | Moving a memory into a trip required a separate command on each card | Drag into the trip and preview the insertion. Verify the saved parent, return to the starting header, keyboard placement and undo |
| UX-037 | Book recipients could view a book’s photos only inside that book | Grant photo access through book, library, individual or linked-person sharing. Verify Me, profile name search, scope overlaps, revocation and direct image requests in `evals/v060-sharing.ts` |
| UX-038 | A single landscape size forced books into a presentation-like layout and carried through to every download | Keep the selected physical size through page composition, preview, page turns, print warnings and export. Check square and portrait layouts, inset and edge-to-edge pages, and exports frozen before a size change. |
| UX-039 | Fill left wide blank bands inside mixed-aspect collages and crop adjustment took place outside the book | Fill the assigned cells. Reposition a crop on the spread with pointer, touch or arrow keys, see the change before release, and verify the result after reload. |
| UX-040 | Review reopened at the first card and Memories returned to the top when switching tabs | Resume the current review card and filter. Keep the review filmstrip inside the viewport. Restore the last position in the memory list and keep scrubber targets clear of the header. |
| UX-041 | Print clusters concealed individual stops and the largest stop supplied the trip name | Print a distinct marker and directory entry for each mapped stop. Use a shared region when supported and keep each memory’s date and place in its caption. |
| UX-039 | A saved Google venue appeared missing wherever only a local place name or camera pin was checked | Resolve the saved place on visible memory and suggestion cards. New confirmations refresh other photos’ suggestions, copied suggestions keep their provenance, and Undo restores only the affected metadata. |
| UX-040 | Recurring-tag memories grouped unrelated occasions and memory labels hid the other venues | Group by capture evidence and preserve photos when retiring old automatic themes. Split clearly distinct venues inside their trip. Keep the capture date and show the venue of each memory. Infer the trip label from its places and photo counts. |
| UX-041 | Two near-identical portraits of one person crowded out a portrait of another person already seen in a group shot | Give known people their own variety scores, account for group and solo coverage, and preserve pins, reviewed picks and stack boundaries. |
| UX-039 | Supporting photos could only be seen as small thumbnails and accepted suggestions could not be reviewed again | Open each reference in the photo viewer, restore focus on close, and verify that Undo restores the previous state and offers the same suggestion again. |
| UX-040 | A venue picked in Google Maps disappeared from photo coordinates and the Photo Map after saving | Verify a saved Google-only venue after reload in the photo info, the place editor and the Photo Map. Resolve the saved Place ID when displaying the venue. |
| UX-041 | Collages put photos in thin slots that cropped out important content | Verify source-pixel retention, no stretching or overlap, page coverage and continuous source coordinates across facing pages. Use the production print assembly to check actual trim edges. |
| UX-042 | Place search and the grid showed different parts of the map | Pan or search with the map open. Confirm that the grid follows the visible pins, keeps its area on refresh and remains usable if Maps fails. |
| UX-043 | Background rotation could overwrite another edit | Check the source revision before applying. Show the edit in the photo history and verify it can be undone without dropping newer changes. |
| UX-044 | An audience-selected cover missed a person | Use all selected people to filter the cover picker and verify the exported cover uses the same photo. An audience change grants no sharing access. |

| UX-045 | Photos previously corrected from a suggestion became evidence for correcting other photos | Keep copied locations out of the reference pool. Show the actual proposed pin and strongest similar reference first. Verify whole-stack correction, Undo, unrelated book edits and the manual picker after dismissal in `evals/location-review.ts`. |
| UX-046 | The similarity graph ignored the Google Maps viewport and both map panels overflowed the gallery | Open both maps together, pan across the bounds and verify the plotted photos match the gallery area at desktop and phone widths in `evals/location-review.ts`. |

| UX-047 | Standouts could only show photos outside a memory | Use the actual book picks and cover to determine whether a photo is unpicked. Verify both assigned and unassigned standouts and a swap in the same memory. |
| UX-048 | A recurring tag could group distant dates and feed a false location suggestion | Group by capture evidence. Verify retired tag memories retain every photo, preserve edited memories, and refuse to borrow a place from a distant capture date. |
| UX-049 | Portrait profile photos rendered as an oval or cut off the subject | Crop the image in a square with a circular preview, verify keyboard framing and a saved square image after reload. |

| UX-050 | A New Zealand book used one inset map page and six directory pages for 100 pins and three unpinned places | Verify a full-bleed facing map, the matching numbers on a compact facing directory, every saved place, and continuous print trim. See `evals/drive-and-book-spreads.ts` and `evals/photobook-render.ts`. |
| UX-051 | A lone photo on a page in Fill frames mode retained a large inset border because its score was below the featured-photo threshold | Verify a single photo in Fill frames mode reaches all trim edges, with the caption overlay, crop controls and print warnings. Preserve explicit Fit and printed notes. See `packages/book/layout.test.ts` and `evals/photobook-render.ts`. |
| UX-052 | Photo viewer removal actions appeared among assessment details | Keep the book and library removal choices behind one named trash icon. Verify the scope, impact, cancellation, failure and restore paths in `evals/processing-review.ts`. |
| UX-053 | Memory names were difficult to locate in long book timelines and matching photos appeared in a separate strip | Use photo-search styling to filter the actual trip and memory timeline. Keep matching photos inside their memory cards. Verify empty results, trip matches, clearing and navigation in `evals/book-workspace.ts` and `evals/v050-search.ts`. |
| UX-054 | The printed city map showed coastlines and a few labels but gave little geographic context | Render a detailed, attributed map continuously across the facing pages with aligned pins. Cache the artwork used by the preview and freeze it in the export. Verify projection and export geometry in `packages/domain/book-map-artwork.test.ts`. |
| UX-055 | Selecting multiple Takeout ZIPs showed only the current transfer and combined all archives into one batch | Register each ZIP as its own visible batch immediately, with individual photos grouped together. Show transfer/checking progress, a forecast and ETA when measurable, and preserve approval before paid work. Verify idempotency and the pending overview in `evals/upload-place-followup.ts`. |
| UX-056 | A manually named venue had to be entered again on every visit | Keep a searchable owner-scoped library of confirmed places from photos and memories. Match within 35 metres for coordinate lookup, show source and distance, and keep private results out of provider caches. Verify radius, owner isolation, fallback and gallery reload in `evals/upload-place-followup.ts`. |
| UX-057 | Calendar place suggestions were visible in the place editor but had no photo-viewer badge | Use the same top-left suggestion action for active Calendar, nearby and rotation suggestions. Verify keyboard/touch access to the suggested place in `evals/upload-place-followup.ts`. |

The manual acceptance, trip, split/regroup and review-queue portions of UX-034, UX-036, UX-040, UX-045, UX-048 and UX-057 remain regression checks for v1. In v2, independently supported automatic placement can be committed by an enabled rule, with visible scope, provenance and Undo. Apply the raw metadata, accessibility, uncertainty, non-propagation and persistence safeguards to both pipelines.

| ID | Scenario | Required observable outcome |
|---|---|---|
| UX-058 | A cross-day place correction or drag creates a new place-day key | Preview the original capture day and resulting destination before release. Verify a same-day return joins, an unknown day stays in Photos, and Undo and reload preserve counts and copy. See `evals/v2-batch.ts` and `evals/v2-browser.ts`. |
| UX-059 | A resolved place-day is absent from interior pages | Independently derive eligible place-day keys and verify actual photo frames, honour intentional omissions and block incomplete export. Preserve frozen exports. See `evals/v2-ingest.ts`. |

For a new regression add: ID, observed route/state/viewport, reproduction, screenshot/test link, expected outcome, fix and owner. Tests should target user outcome rather than freeze incidental implementation details.
