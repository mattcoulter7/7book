# Memory timeline and photo library verification

Status: PASS in the isolated test environment

## Intent and interaction

- Keep a trip together while giving each moment its own seven-photo spread. The timeline shows trip and moment counts, keeps child photo strips visible on expansion, and offers keyboard and touch access.
- Regrouping shows counts and requests confirmation before applying. Manual selections, crops, notes, and confirmed trip membership stay available. Unsorted photos and uncertain moments are visible for review.
- The similarity map links thumbnail neighbors, shows assessment scores and current picks, and lets the reader filter to a selected radius.
- Grouping All Photos by upload batch makes a previous ZIP available for another book. The existing check and Add to book controls handle batch reuse and undo.
- Names use visible activity and place evidence. Notes can appear on the relevant spread. Existing private notes require an explicit inclusion or edit.

## Evidence

| Scenario | Environment | Observed result |
| --- | --- | --- |
| Timeline | Chromium responsive matrix, Chromium mouse and touch, Firefox keyboard, WebKit touch | Counts, collapse, child navigation, rename, reparent, sibling position preview, regroup confirmation, and reload passed |
| Existing memory detail | Chromium responsive matrix | Name and note edits persisted, legacy note opt-in worked, picks saved, and late draft did not overwrite an edit |
| Regroup and migration | Disposable PostgreSQL 16 with pgvector | Fresh schema through migration 031 passed. A 52-photo weekend split into four seven-pick moments under one trip. The manual pick stayed pinned. Separate protected trips remained distinct in the preview. A corrected date moved a legacy undated photo. Stale preview rejected |
| Similar photos | Chromium 390–1920 CSS px, Firefox, WebKit | Photo links, picks, score colors, radius counts, lightbox navigation and focus return passed. Motion recording captured thumbnail displacement, with the same change immediate under reduced motion |
| Upload groups | Chromium 320–1920 CSS px, Firefox, WebKit | A synthetic ZIP kept its name after transfer cleanup. Gallery bounds and scoped axe check passed. A 505-photo add failed atomically when one photo was unavailable and succeeded on retry. The action and undo also passed with 6,000 IDs through the API |
| Print | Chromium and unit fixtures | 18-page PDF generated from the shared layout. The proof page showed chapter, moment and caption without overlap. Unit fixtures covered one to seven photos and kept old descriptions off the spread |

The production build, TypeScript check, 36 package tests, Compose configuration, and existing UX hardening suite passed. The broader workspace suite passed in sections against the production build. This host required `WAVE31_SOFTWARE_WEBGL=1` to run the existing interactive place picker regression in Chromium. Screenshots were inspected at representative desktop and mobile widths, including the active reorder, similarity view, batch gallery, and print proof. No approved screenshot baselines changed.

Local evidence is under `.local/wave31-evidence`, `.local/similarity-evidence`, `.local/upload-batch-evidence`, and `.local/memory-tree-proof`. The database regression can be rerun with `evals/memory-tree.ts` against a dedicated migrated database named `seven_tree_eval`.

## Review and limits

Independent review found a legacy undated correction bug, a regroup summary mismatch, a title-undo side effect, and excessive spreads when only the capture day was known. The implementation now handles each case, and the regression suite covers the grouping cases.

The unchanged drag tests caught a gap moving when Unsorted help text disappeared on pickup. The fix keeps that row in place through the drag. A focused check observed both selected photos in the new-memory preview before release and in the same persisted memory afterward.

Testing used synthetic photos, fixture place responses, and disposable services. A live reverse-geocoding provider and owner-rated photo selections were outside this verification. The deployed 7book environment was outside the test environment.
