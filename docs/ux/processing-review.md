# Upload review, processing reports and PDF limits

Historical verification record. [Current product guidance](PRODUCT-STANDARD.md) and [AGENTS.md](../../AGENTS.md) govern the single current shell, automatic processing and export workflow.

**Status: PASS for the changed journeys in local fixtures**

Scope includes the photo library, Add photos, Activity, Reports, the enlarged photo viewer, Action required and Print & export. The checks cover UX-005, UX-007, UX-014, UX-021, UX-024, UX-027, UX-029, UX-030 and UX-034.

## Intent and interaction

- A completed upload appears in Upload batch with a link to its estimate. An archive can be checked for exact duplicates before approval without writing its photos to the library. Review later returns to the library, and the estimate remains available after reload.
- Reports uses the workspace sidebar. Self-hosted users enter prices per million tokens for the current assessment model. Hosted users see credits. Daily figures provide a keyboard-accessible view of the chart data.
- The enlarged viewer uses its existing information panel for processing history and scoped photo removal. The confirmation describes the impact before making the change.
- Search keeps keyboard focus in the field while the user moves through suggestions. The PDF limit saves inline and takes effect when the user requests an export.

## Evidence

The browser fixtures use synthetic images, authenticated sessions and an isolated local PostgreSQL database. Captures are under `.local/processing-review-evidence/` and `.local/location-review-evidence/`.

- `npm run build`, `npm run typecheck` and `npm test` succeeded. All 55 unit tests passed. Migrations 050 through 052 applied successfully.
- `evals/processing-review.ts` succeeded in Chromium at 320, 390, 768, 1024, 1440 and 1920 CSS px, Firefox at 1440 px and WebKit at 390 px. This covered touch, keyboard, failure handling, reload and page geometry.
- `evals/location-review.ts`, `evals/hosted-processing-review.ts` and `evals/pdf-size-limit.py` succeeded. The renderer also processed an export job created through the application against the fixture database.

| Journey | Observed result | Evidence |
| --- | --- | --- |
| Upload transfer and review | A throttled transfer showed a live speed. Three ZIP entries with two exact duplicates yielded a quote for one assessment. The photos were absent from the library until approval. | `upload-speed-1440.png`, `upload-estimate-1440.png`, `library-deferred-1440.png` |
| Model change during processing | The real assessment entry point paused a previously approved photo before invoking the replacement model. Approving the new estimate requeued the assessment. | `evals/processing-review.ts` |
| Credits and costs | A hosted fixture quoted one credit and recorded no credits used before approval. The ledger and report agreed after the fixture settled a credit. Self-hosted reports and the viewer showed costs from saved rates and synthetic provider usage. | `report-1440.png`, `evals/hosted-processing-review.ts` |
| Daily figures | At 320 CSS px the table and charts stayed within the workspace, with readable headings and amounts. | `daily-chromium.png` |
| Photo removal | Removal from one book left the photo in the library. Library deletion could be undone. A simulated failed deletion displayed its error beside the confirmation, restored focus to Keep photo and supported Escape back to the opening control. | `viewer-removal-1440.png`, `viewer-removal-rejected-1440.png`, independent 390 px Chromium check |
| GPS suggestions | A fixture containing both a street address and named businesses showed the named places. Reference pins, rejection, manual picking and stored corrections were exercised. | `nearby-choice-390.png`, `manual-place-1440.png`, `evals/location-review.ts` |
| Search dropdown | Arrow keys and Enter kept focus in the search field and applied the selected suggestion. Touch selected an option in Chromium at 320 px and WebKit at 390 px. | `search-suggestions-1440.png`, `search-webkit-390.png` |
| PDF export | A 300 MB setting persisted after reload. The app froze a 1 MB cap in an export job and the production renderer published a 989,176-byte PDF. An independent Chromium test confirmed that ICC colour, individual print PDFs, 300 DPI page images and trim were preserved. An impossible cap produced a terminal size-limit result. | `pdf-settings-1440.png`, `book-1mb.pdf`, `evals/pdf-size-limit.py` |

## Review

Independent review reproduced and verified fixes for pausing on a model change before assessment, compressing ICC-tagged PDF images, fitting daily figures on a narrow screen and restoring focus after a rejected removal. It also inspected the live transfer, estimate, named-venue and keyboard search captures.

The verification used synthetic provider usage and a simulated Google Maps response. Live Google results, production provider invoices and real credit purchases were outside the fixture scope. Earlier assessments without recorded token usage remain unpriced. Existing photo places were preserved because there was no reliable way to distinguish a historical automatic address from a user-confirmed place. No screenshot baseline was changed.

The legacy visual-search suite reached its provider-dependent checks and timed out against the default local image-service configuration. Automatic execution review blocked the command to start a second local server with that suite’s fixture endpoints. The changed dropdown passed the browser checks above.
