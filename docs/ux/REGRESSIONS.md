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

For a new regression add: ID, observed route/state/viewport, reproduction, screenshot/test link, expected outcome, fix and owner. Tests should target user outcome rather than freeze incidental implementation details.
