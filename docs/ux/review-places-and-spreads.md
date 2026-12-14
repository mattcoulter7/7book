# Action Required, saved places and photo layouts

Scope covers a book’s Action Required screen, photo details, Photo Map, and print preview and export. Related standards include UX-034, UX-035 and UX-038 through UX-041.

## Intent and interaction

- Reference thumbnails open the existing photo viewer with keyboard, mouse and touch. Closing it returns focus to the thumbnail when the suggestion remains visible.
- Undo restores the last accepted suggestion after a reload in the same tab. A later edit to the affected photo or memory is preserved. A place, date or rotation can return to review when the supporting evidence still holds.
- A saved Google Place ID resolves to a pin and coordinates in photo details and Photo Map. An address picked by hand or supplied by the camera keeps its existing coordinates. Google-only coordinates are retrieved for display while the app keeps the place ID as the durable reference.
- A page belongs to one memory. Collages retain at least 88% of each photo’s pixel area in the default fit mode. The layout can use an extra page to give the photos room. A photo spanning two pages needs compatible proportions, at least 240 effective PPI and at least 85% source retention. When a panorama starts on a right-hand page, the layout can put a companion from the same memory first to reach the next facing pair.

## Evidence

| Scenario | Viewport and input | Observed result | Evidence |
|---|---|---|---|
| Open supporting photos and undo after reload | Chromium at 1440, keyboard and pointer. Chromium at 390, touch with reduced motion. Firefox and WebKit at 1024. | Opened the correct reference and returned focus. Undo restored the prior metadata and reoffered the suggestion, including its three references. | `evals/review-and-spreads.ts`, `.local/review-and-spreads-evidence/` |
| Undo rotation and move | Test database and image service | The prior crop, dimensions and rotation suggestion returned. A move was undone after a separate book revision changed, restoring the original memory and inclusion. | `evals/review-and-spreads.ts --image-service` |
| Saved venue and map marker | Chromium at 390 with touch and a Google Maps SDK fixture | A search result with no independent geocoder match saved a Place ID, opened from the photo map after reload and showed its resolved coordinates in photo info. | `evals/v050-google-maps.ts`, `.local/v050-evidence/google-venue-*.png` |
| Single-page, facing and collage previews | Chromium at 320–1920, Firefox and WebKit at 1024 | Both panorama halves cover the leaf and share one source crop. The single-page showcase reaches trim. The mixed collage preserves the square and wide photos with room around them. | `evals/review-and-spreads.ts` |
| Physical print and crop matrix | Chromium PDF plus production PDF and image assembly | Tested all nine sizes, one to seven picks, both fit modes, and mixed source ratios from 0.21 to 4.1. Sampled both outer edges and the center seam in the exported 300 PPI images. | `packages/book/layout.test.ts`, `evals/photobook-render.ts` |

The local production build and all 46 unit tests passed. Reviewed the desktop and mobile screenshots and the independent Chromium print render. The review caught missing coordinates in photo info, double-counted panorama warnings and keyboard focus on reference close. The changed flows were checked again after those fixes.

Production access and the specific Dragon Hot Pot photo were outside this test. The old location case was exercised with a saved Place ID and the Google Maps fixture. The browser suite uploads synthetic screenshots with the pull request checks.
