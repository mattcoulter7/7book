# Trips, places and photobook verification

The checks cover the Memories board and timeline, the memory editor, shared editing, the book preview and the print scene. They exercise direct manipulation, keyboard access, preservation of manual changes, accurate counts and durable updates. Upload and PDF verification is documented [in the processing review](processing-review.md).

## Interaction

- The trip name is edited inline. Enter saves, Escape cancels and keyboard focus follows the edit. A shared region supplies the default; a custom title supports occasions such as a birthday.
- The existing place search applies a single choice to selected photos. Owners editing a memory choose whether to update its photos too. The confirmation is inline and puts keyboard focus on **Memory only**. Going back returns focus to the search.
- The board renders one representative per photo stack. The photo count includes the entire stack. Dragging previews the arriving photo and shifts the other tiles before the button is released. The existing keyboard commands also move photos and memories.
- The print map frames the primary group of stops and keeps isolated stops in the numbered directory. The preview and renderer consume the same print scene.

## Evidence

| Journey | Result | Evidence |
| --- | --- | --- |
| Trip rename | A Melbourne fixture initially showed the shared region. A keyboard edit saved a custom name and preserved it after reload. | [Desktop trip](screenshots/trips-and-places/renamed-trip.jpg), `evals/trips-places.ts` |
| Memory place | Memory-only left stored photo places intact. Updating the photos saved the new place, and Undo restored the photo overrides. The independent 390 px check observed both choices and the return path within the viewport. | [Mobile confirmation](screenshots/trips-and-places/apply-place-to-memory-390.jpg), `evals/trips-places.ts` |
| Consolidation | Two same-day automatic memories with matching venue records and different IDs combined. Undo restored their memberships, and the protected memory and its note survived both operations. | `evals/trips-places.ts` |
| Photo stacks and dragging | The stack displayed one representative. The held cross-memory drag showed insertion and sibling displacement. Release changed the saved destination, and Undo restored the source. The workspace suite also checked keyboard moves, touch selection and a rejected move. | [Dragged photo](screenshots/trips-and-places/dragging-between-memories.jpg), `evals/trips-places.ts`, `evals/wave31.ts` |
| Map and caption | The New Zealand map framed the New Zealand stops, and Melbourne Airport remained in the directory. The print scene included the named memory and the custom trip title. | [Map and directory](screenshots/trips-and-places/new-zealand-map.jpg), [Memory caption](screenshots/trips-and-places/memory-caption.jpg), `packages/book/layout.test.ts` |
| Combined upload and print changes | Estimated cost, transfer speed, reporting and PDF cap were exercised using synthetic files. The renderer produced a 989,176-byte book under a 1 MB cap. An active crop was inspected in the preview. | [Upload estimate](screenshots/trips-and-places/upload-estimate-1440.jpg), [Transfer speed](screenshots/trips-and-places/upload-speed-1440.jpg), [Reports](screenshots/trips-and-places/report-1440.jpg), [PDF limit](screenshots/trips-and-places/pdf-settings-1440.jpg), [Crop preview](screenshots/trips-and-places/dragging-crop-1440.jpg) |

## Review

Independent review exercised trip renaming at 390 and 1440 CSS px and the corrected place confirmation at 390 CSS px. It prompted stronger preservation of covers, focal points and explicit venue decisions, restricted exception changes to the undo scope, and caught confirmation focus that obscured the choices on mobile. The revised prompt kept all three controls visible and returned focus to the map search when requested.

The focused browser suite passed. The local workspace suite passed its gallery, accessibility, touch and drag assertions and timed out at the separate distance-sort step because the local server was running with a Google fixture configuration. The pull request runs the full workspace suite with its configured maps fixtures.

The browser fixtures use synthetic photos, an isolated database and simulated Google Maps responses. The screenshots use those fixtures. Live Google location results and drag performance on a physical phone were outside this verification. No visual baseline changed.
