# Repository UX hardening

Historical verification record. Current guidance is in [AGENTS.md](../../AGENTS.md) and [Product standard](PRODUCT-STANDARD.md). The previous navigation and review flow are retained here as evidence of the tested release.

**Status | BLOCKED for live verification.** The scope covers the app shell and profile menu, book and account photo libraries, imports, memory editing and movement, Activity, notifications, billing, archive and print export. Live Google Photos selection, federated sign-in and Stripe Checkout require configured test integrations.

Standards covered include gallery, memory, drag and drop, Activity, import, billing and responsive shell patterns. The new regression cases are UX-024 through UX-029.

## Intent and interaction

- Choose photos from one Add photos menu. Keep the original gallery’s selection when the library is open and give the customer one active gallery at a time.
- Keep photo changes attached to the current selection. Name the consequences before removal, show rejection inside the confirmation and return focus on Escape.
- Keep the text the customer wrote when saving fails. Resume autosave after reload or reconnect and show both versions when another edit has been saved.
- Show the work that is actually transferring or processing. Surface terminal failures after processing stops. Retry a failed export using its original snapshot.
- Use existing photo tiles, contextual buttons, the persistent sidebar and the print layout. Use the workspace Book tab for preview and export. Keep checkout and privacy confirmations explicit.

## Evidence

Local evidence uses synthetic photos, a dedicated PostgreSQL 16 and pgvector container, the real Next app, and the local image service and renderer. The browsers use session cookies for the fixture accounts. The hosted fixture uses seeded assessments and embeddings. It substitutes Stripe responses and checks signed events, the ledger and the app’s responses. Captures and recordings are under `.local/ux-hardening/evidence/`, `.local/wave31-evidence/`, `.local/wave4-feedback-evidence/` and `.local/wave5-evidence/`.

| Scenario | Browser and viewport | Actual result | Evidence |
|---|---|---|---|
| Profile, library picker and photo removal | Chromium at 390 CSS px, keyboard and mouse | Tab entered the profile menu and Escape returned focus. Canceling a slow library request kept the picker closed. The open picker showed one gallery, and closing it retained the book selection. A rejected removal explained the failure inside the panel and allowed Escape | `evals/ux-hardening.ts`, `profile-keyboard.png`, `library-picker.png`, `gallery-action-error.png` |
| Gallery count, layout and selection | Chromium at 320, 390, 768, 1024, 1280, 1440 and 1920 CSS px | Empty, single-photo, sparse and 523-photo books retained their geometry and counts. Attaching a photo updated both counts to 524 and persisted through reload. Mixed and additive selections, delayed images and fonts, and the lightbox passed. Deliberately invalid geometry and counts failed their assertions | `evals/wave31.ts`, gallery captures |
| Failed autosave and newer edits | Chromium at 390 CSS px, request failure and reload | The draft stayed visible after a failed request and saved once the page reloaded. A second edit produced a version choice and kept the newer saved value when requested | `evals/ux-hardening.ts`, `title-draft-conflict.png` |
| Activity and narrow memory editor | Chromium at 320 and 390 CSS px, keyboard and pointer | The focused memory title stayed above the Activity dock. A terminal photo failure remained visible without active work. Interrupted transfers had no active progress bar | `thought-cloud-mobile.png`, `activity-failure.png`, `interrupted-upload.png` |
| Live board moves and atomic undo | Chromium at 1440 CSS px, touch at 390 CSS px, keyboard and reduced motion | Neighboring cards shifted before release. Cross-memory and multi-photo moves showed their destinations. Undo survived reload. Horizontal and vertical auto-scroll passed separately. Rejected moves rolled back, and an eighth manual pick left both memories’ picks unchanged | `evals/wave31.ts`, `board-interactions.webm`, `drag-*-held.png` |
| Full-size photo, similarity view and page turning | Chromium at 390×844, 768×1024, 1024×768, 1440×900 and 1920×1080, plus 320×760. Firefox and WebKit at 1024×768. Mouse, touch, keyboard and reduced motion | The viewer decoded 4032×3024 images and returned focus after dismissal. Photo notes and corrections persisted. The book surface held its dimensions during a turn and both sides of the moving leaf were visible. The chooser closed from the keyboard in WebKit | `evals/wave5.ts`, `page-turn-frames.png`, `book-preview-trace.zip` |
| Export retry and PDF output | Chromium at 390 and 1440 CSS px, real local renderer | The terminal retry reused the same job and snapshot. The two-page and six-page PDFs both had 720×576 pt MediaBoxes, facing-page order, and seven original-resolution embedded images per fixture | `evals/ux-hardening.ts`, `evals/wave4.ts`, `evals/wave5.ts`, `export-page-1.png` |
| Hosted account flows and local ingestion | Hosted app fixture, PostgreSQL and real image service | Signed webhook replay, credit accounting, ZIP ingestion, archive restore, account closure withdrawal and private photo access passed. The local image service prepared a real fixture original and automatic recovery settled one credit | `evals/wave4.ts`, `evals/wave5.ts`, `billing-390.png`, `privacy-closure.png` |

`npm run typecheck`, `npm test` (16 tests), and `npm run build` passed. The original checkout hit a Next manifest error while an existing development process shared `.next`. The isolated worktree build succeeded. `node --import tsx evals/ux-hardening.ts` (seven focused checks), `evals/wave31.ts`, `evals/wave4.ts` and `evals/wave5.ts` exited 0 with their respective isolated fixture environment. The hosted billing and photo-lightbox scans and the workspace gallery, board and editor scans reported zero automated axe violations.

## Review

Independent Codex review inspected the 320, 390, 1024 and 1440 CSS px captures and reviewed the diff. It found focus lost after rejected photo removal, interrupted transfers counted as active, repeat export failures hidden by dismissal, the Activity button overlapping a narrow title, delayed library responses reopening the chooser, and cached notes reopening with an out-of-date version. The fixes retain focus, report each transfer state, keep failed work in Activity, move Activity into a narrow-screen dock, cancel a closed chooser’s request and revalidate reopened notes.

The board recording and page-turn recording were reviewed through sampled frames as well as active screenshots. The board test waits for the restored membership before acting again and checks each scroll axis from a separate pointer position. Its manual-pick fixture now records a manual selection explicitly so the cap assertion exercises the intended mode.

No screenshot baselines changed. Production credentials and customer photos were outside the fixture environment.
