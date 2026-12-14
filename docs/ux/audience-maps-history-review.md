# Audience, photo maps and edit history

The book uses the same inline title interaction as a memory. The cover picker only shows photos containing all selected audience members. A selected audience member can be a linked profile or an imported Google Photos person. Audience settings have no effect on sharing access.

The All photos date link opens a filter for that day. The location link opens the live map. Its viewport controls the grid, and location refreshes preserve the camera. The printed memory map uses licensed artwork, photos and place captions. The live book map opens in the app with Google attribution.

The viewer's suggestion link starts review for the current photo and offers the rest of the book when finished. The worker applies a high-confidence rotation to an untouched original and records it with the prior transform. Photo history also shows crop and metadata corrections. Undo checks the relevant current edit before reverting it.

| Verification | Evidence |
|---|---|
| Inline title, audience cover after reload, inclusion in the export snapshot, and standout score keyboard input | `evals/audience-map-history.ts` |
| Map viewport, replacing map pins on refresh, saved venue, keyboard controls and unavailable map | `evals/audience-map-history.ts`, `evals/v050-google-maps.ts`, and independent Chromium review |
| Focused suggestions and photo history | `evals/audience-map-history.ts` and desktop screenshots |
| Automatic rotation and Undo | Independent check against the running image service and `evals/audience-map-history.ts --image-service` |
| Print map framing, interior layouts, facing crops and overlays | `packages/book/layout.test.ts`, `evals/photobook-render.ts` and print preview screenshots |

Screenshots are captured with synthetic photos. The map screenshot uses a Google SDK fixture. The independent review also verified that a failed map request leaves photos visible and an activity refresh leaves the camera in place. Hosted billing was reviewed in code. Google basemap imagery remains in the live app under the [Google Maps Platform Terms](https://cloud.google.com/maps-platform/terms).
