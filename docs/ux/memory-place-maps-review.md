# UX verification record — memory search, photo removal and detailed map artwork

Status: PASS for the exercised journeys. Release CI remains the merge gate.

Scope: photo viewer, book Memories and Book tabs, place metadata and saved venue relations, map preview and print export.

Standards: contextual controls, safe deletion, accessible keyboard/touch paths, print agreement, UX-052–054.

## Intent and interaction

- Find a named memory using the existing search styling and jump to it in the timeline, including its enclosing trip.
- Open one trash icon in the photo viewer, choose the book or library, then review the existing removal impact. Keep or confirm the action.
- Generate the full-width book map with detailed Geoapify artwork, existing numbered pins and the places directory. The exported snapshot uses the same cached map as the preview.
- Preserve saved venue relationships under a provider-independent identity and allow subsequent place edits to clear it.

## Evidence

| Scenario | Viewport/browser/input | Actual result | Evidence | Status |
|---|---|---|---|---|
| Detailed Melbourne map | Chromium 390, 768, 1024, 1440, 1920; Firefox 1440; WebKit 390 | Two adjacent pages, same raster source and continuous geometry; road network, suburbs, water and numbered pins visible | .local/memory-place-evidence/map-*.png | PASS |
| Memory search | Chromium 1440 keyboard and 390 touch | Empty result and matching result, jump and focus on the selected memory | .local/memory-place-evidence/search-*.png | PASS |
| Photo removal | Chromium 1440 keyboard and 390 touch | Removal controls absent from assessment; trash opens per-book and library scopes; cancellation retains photo; rejected removal retains confirmation; successful removal changes membership | .local/memory-place-evidence/trash-*.png; evals/processing-review.ts | PASS |
| PDF map proof and frozen scene | Chromium print | Printed pages use one continuous 4096 × 1448 Geoapify PNG; export preflight accepts the same preview hash and the snapshot retains its cache key | .local/memory-place-evidence/print-preview.png, map-spread.pdf | PASS |
| Cache authorization | Unauthenticated request | 404 for map artwork; authenticated owner loads it | local browser fixture | PASS |

Commands: npm run typecheck; npm test; npm run build; evals/processing-review.ts; focused browser and print proof using the dedicated wave31 fixture. Existing approved baselines were untouched. The detailed raster used real Geoapify output for public Melbourne fixture coordinates, saved in the dedicated fixture database; photos are synthetic. The cached map artwork and PDF were inspected visually. The final export worker's complete production job is covered by release integration checks and deployment verification.

## Review

Self-review in this session. Visual inspection identified a redundant native search clear button and cramped date layout. The search uses one clear action and a stacked date. The scope choices are hidden during confirmation so the controls fit in the mobile viewer. The first CI run caught an existing drag journey whose destination moved below the viewport when a new search row was added. The memory search now uses the existing map and similarity toolbar, retaining the desktop timeline's vertical geometry. No visual baselines were changed.

Remaining limits: provider outages or daily budget exhaustion use the existing vector map; previous frozen exports retain their historical scene. CI exercises the full workspace and renderer suites. No independent reviewer was available.
