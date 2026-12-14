# Location review verification

Status is PASS for the locally tested journeys.

The review card shows the proposed venue, address or pin beside its reference photos. Similar-photo recommendations rank by visual similarity within the capture-day window. Review includes every photo by default. The picked-only filter starts at the strongest suggestion in that scope. Applying a correction updates eligible versions in one change, and Undo restores the group.

Accepting a suggestion records the location on the photo. Future location matching uses independently recorded capture data. Dismissing the final place choice opens the photo's existing place picker and moves keyboard focus to the search field.

## Evidence

| Scenario | Verification |
|---|---|
| Location ranking, a legacy copied location, applying after an unrelated book edit, and applying and undoing changes across a saved stack and a separate Takeout variant | Dedicated fixture database plus the review UI in `evals/location-review.ts` |
| A visible venue name, biased Google search, GPS-only alternatives, review scope, clear pin links, keyboard focus after the last dismissal, and cover order | Chromium with synthetic photos and a Google Maps SDK fixture in `evals/location-review.ts` |
| Google Maps viewport and similarity graph | Chromium at 320, 390, 768, 1024, 1440 and 1920 CSS px. Checked the filtered photos, document width, panel boundaries, and phone zoom controls. |
| Prior reference-photo interactions, Undo after reload and book layout interactions | Chromium, Firefox and WebKit in `evals/review-and-spreads.ts` |
| Google place picker, persisted Google ID, previously saved photo history, and audience cover behavior | `evals/v050-google-maps.ts` and `evals/audience-map-history.ts` |

The independent reviewer tested the combined maps at six widths, opened a proposed pin, dismissed the place alternatives with keyboard focus on search, and verified no location fan-out in an isolated database. The phone zoom controls sit below the graph to give small photo sets room.

Desktop place review and desktop and phone maps were inspected. The browser checks produce screenshots in `.local/location-review-evidence/`. The GitHub checks publish them in the browser evidence artifact. The production build, typecheck and 46 unit tests ran locally. The new place flows use simulated provider responses and synthetic photos. Live Google data and Home Lab are outside this verification run. Exports use place names and coordinates available from independent sources. Google-only place IDs resolve in the interactive app.
