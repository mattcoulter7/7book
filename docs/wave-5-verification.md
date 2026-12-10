# Wave 5 UX verification

Status: BLOCKED for live Google Photos verification. The local build and fixture checks passed.

Scope: Photo galleries and viewer, imports, My books, memory and book preview, print export, processing recovery.

Standards: Product standard, patterns for selection, contextual controls, activity, and export, and the release acceptance checks.

## Intent and interaction

- Open a photo from a fast thumbnail grid and see its full pixel dimensions in the shared viewer. Keep its date and place visible, and use adjacent icons for corrections, notes, and assessment details.
- Switch between the gallery and similar photos in two dimensions. Project the current photo embeddings on the server and give coincident points a keyboard-accessible route to each photo.
- Use one Add photos menu for local photos, folders, and the Google Photos Picker. Keep consent at the Google import step.
- Use the same circular checks and Shift range on book covers as on photo tiles. Move selected books to the existing reversible archive.
- Open a memory’s spread directly in the enlarged preview. Support pointer and touch page turns, button navigation, Escape, and reduced motion.
- Confirm print warnings once per reviewed revision. Require a renderable scene and keep the print layout and preview consistent.
- Retry incomplete photo processing automatically while respecting cancellation, invalid files, and credit accounting.

## Evidence

| Scenario | Viewport/browser/input | Actual result | Artifact or test | Status |
|---|---|---|---|---|
| Compact import menu, gallery and 2D photo map | Chromium at 320, 390, 768, 1024, 1440 and 1920 CSS px, with touch at 320 and 390. Firefox and WebKit at 1024 px. | Menu stayed within the viewport and Escape restored trigger focus. The map showed six comparable synthetic photos, exposed nearby photos and supported keyboard navigation. | `add-*`, `similarity-*` | PASS |
| Full-resolution viewer and metadata | Same browser matrix, plus an isolated Chromium save-and-reload check. | The grid requested thumbnails. The viewer decoded a 4032 × 3024 image and showed capture date, location, the 92/100 assessment and its evidence. A book-scoped date correction and a per-photo note survived reload. Another account received 404 for the full-size image and an empty similarity result. | `photo-info-*`, `note-*`, `evals/wave5.ts` | PASS |
| Book selection and archive | Chromium 1440 px, keyboard and Shift-click. | Selecting the first and third books included the second book. Archive updated all three and Undo restored them after reload. | `books-selected.png` | PASS |
| Enlarged memory spread and moving page | Same browser matrix. Pointer drags at Chromium 390/1440 and Firefox/WebKit 1024. Keyboard and reduced motion checked separately. | The link opened the requested memory. Vertical pointer movement changed the curve before release, the shadow appeared during the drag and the preview box held its size. Clicking the backdrop dismissed the preview and returned focus to the enlarge icon. | `preview-*`, `curl-*`, `motion-contact.png` | PASS |
| Export with outstanding warnings | Chromium 1440 px and the local Chromium/Python renderer. | The unchecked control blocked export. Checking it produced an authenticated PDF whose snapshot matched the preview. The PDF contained six 720 × 576 pt pages, facing-page order and original-size embedded photos. | `reviewed-draft.pdf` | PASS |
| Automatic processing recovery | Isolated PostgreSQL/pgvector fixture and real image decoder. | A failed preparation re-entered the work list and produced derivatives. Unreadable and canceled work stayed out. Hosted reservation cancellation released the credit. Repeated stage completion spent exactly one credit. Missing storage returned 503 and a corrupt JPEG returned 422. | `evals/wave5.ts` | PASS |
| Google Photos | The three browsers confirmed the unavailable state of an unconfigured Picker. | The configured path uses the Google Photos Picker. The fixture and local installation have no approved Google OAuth setup to exercise real selection and download. | `add-*` | BLOCKED |

`npm run typecheck`, `npm test` (16 tests), `docker compose config -q`, and the production web/image Docker builds exited successfully. The Wave 5 fixture ran against `http://127.0.0.1:3195` with `node --env-file=.local/wave4.env --import tsx evals/wave5.ts`. It used the isolated `wave4_ux` database, synthetic images, and seeded embeddings. The Wave 4 regression suite also passed with renderer, browser and axe checks enabled, including a Chromium touch page turn and the existing credit, ZIP and cancellation flows. The local Docker stack served HTTP 200 at `http://7book.localhost:18080/` after the update. The unauthenticated new full-image route returned 404 with `private, no-store`.

The local Docker model caches were empty. I restored the pinned embedding and rating model files from the workspace cache, verified the rating blob digests, and switched the local rating connection from the unreachable host address to the Docker service. The live services returned a normalized 768-dimensional embedding and a valid assessment score for a synthetic photo. Existing background work resumed, with successful embeddings and an assessment in progress. A separate 480-vector check produced finite map positions, kept identical vectors coincident and placed dissimilar vectors farther apart.

Evidence is under `.local/wave5-evidence`. I inspected import, similarity, assessment, book selection and preview screenshots at narrow, tablet and desktop widths. I also reviewed frames from the recorded desktop turn through load, drag and release. The Chromium checks found zero axe violations on the returned preview at 390 and 1440 px. No approved screenshot baselines were changed.

## Review

An independent Codex review reproduced the stable mobile drag, keyboard page navigation, preview focus return and map editor arrow keys. Its findings led to private no-store image delivery, bounded image preparation, printable text on acknowledged drafts, recovery backoff and credit fixes, asset-scoped photo controls, and improved joins in the page curl. The checked local journeys passed. Live Google Picker remains blocked pending the deployment’s authorized configuration.
