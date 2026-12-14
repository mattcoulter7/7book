# Book review and capture grouping

Status is PASS for the local checks described below.

Standouts shows well-rated photos outside the current book picks, including photos that already belong to a memory. Action Required links directly to print quality and shows the measured resolution on the relevant photo. A move suggestion links to the destination memory, and photo information links to its memory in the current book.

The profile crop uses a square frame with a circular preview. Dragging and the arrow keys reposition the photo. The zoom control and preview keep edits specific to the profile picture. The active memory timeline, counts and book omit memories with no available member photos. A photo move can still be undone.

Capture time, location and visual similarity drive automatic memory grouping. The worker splits legacy automatic tag memories that are eligible for regrouping. It preserves manually reviewed memberships and any group it cannot safely rebuild. Both review and the photo place editor use nearby capture time to qualify location evidence from a memory.

| Journey | Verification |
|---|---|
| Assigned and unassigned standouts, same-memory swap, print quality and destination-memory navigation | Chromium on synthetic book data in `evals/book-review-followup.ts` |
| Empty memory after a move, Undo and the photo-info memory link | Chromium on the same book fixture and independent review |
| Library and uploaded profile photo framing | Mobile-width Chromium, keyboard focus and movement, an actual image-service response, and a saved 256 ? 256 image after reload |
| Removed tag grouping, retained protected and partial groups, and distant location evidence | `evals/v050-themes.ts` and independent checks against the fixture database |
| Prior suggestions, Google Maps filtering and print layout | `evals/location-review.ts` and `evals/review-and-spreads.ts`, including Firefox and WebKit on the reference and book preview journeys |

Screenshots are captured in `.local/book-review-evidence/` and published by the browser job. Independent review reproduced the new review and profile journeys at phone and desktop widths and inspected screenshots. The fixture image service uses the real photo-crop handler. Production books and profile photos are outside this verification run.
