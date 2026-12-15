# Book proofs and workspace navigation

## Intent and interaction

- The existing Book size control adds 8 × 6, 11 × 8.5 and 14 × 10.5 inches, plus A4 and A5 in portrait and landscape. Preview, print warnings, PDF and page images use the same trim.
- Drag a cropped photo in the proof or move it with the arrow keys. Fill covers each collage cell. Fit preserves the whole photo. A crop saves on release, supports undo and stays in the browser for recovery if the save fails.
- The print map uses a number and a brand colour for each stop, with the same number in the place directory. Named places without independently saved coordinates can appear in the directory. Where there’s evidence for a shared region, it names the trip while the printed caption identifies the date and specific memory place.
- Action required resumes at the current card, including in the picked-only view. The filmstrip uses arrow keys and touch scrolling. Memories restores its last position and provides a trip and memory index. A memory can open its parent trip.
- The library groups by book, memory or place and filters missing dates, names and coordinates. A photo can appear under more than one book or memory. Selection and bulk actions operate once per photo, and range selection follows the visible tile instances.

## Evidence

| Scenario | Browser and input | Observed result | Evidence |
|---|---|---|---|
| Melbourne print map | Chromium desktop and phone | Three numbered pins and the corresponding names. 1000 Steps appears on land east of the detailed regional extract. | [Desktop](screenshots/book-workspace/map-1440.png) · [Phone](screenshots/book-workspace/map-390.png) |
| Mixed-aspect fill | Chromium desktop mouse and phone touch | Both collages fill their cells. The crop moves during the gesture and survives reload. | [During drag](screenshots/book-workspace/dragging-crop-1440.png) · [Saved spread](screenshots/book-workspace/collage-1440.png) · [Phone](screenshots/book-workspace/collage-390.png) |
| Size and caption | Chromium desktop | A5 portrait reflows the same picks. The caption keeps the trip region, date and place. | [A5 portrait](screenshots/book-workspace/a5-proof-1440.png) |
| Review cursor | Chromium desktop and phone | Switching tabs returns to the same item. Suggestions precede place issues and low print resolution follows them. | [Action required](screenshots/book-workspace/review-1440.png) |
| Library grouping | Chromium desktop | Memory groups show their capture dates. The missing map coordinates filter narrows the same gallery. | [Library filters](screenshots/book-workspace/library-1440.png) |

The [workspace browser suite](../../evals/book-workspace.ts) runs against a seeded app and uploads viewport checks, thumbnails, trip navigation and crop video with the workspace CI artifacts. The [render suite](../../evals/photobook-render.ts) verified all 16 physical PDF trims, facing order, raster dimensions, outer edges and the panorama seam.

## Review and limits

An independent Chromium review checked the live map, memory position and picked-only review restoration, and selection across overlapping library groups. It identified the map coverage seam, sticky-header obstruction, range anchoring and crop recovery issues. The workspace browser checks and focused layout tests cover these paths.

The fixtures use synthetic photos. Print detail depends on the geographic data available at each stop. No physical proof was ordered. Existing visual baselines were kept.
