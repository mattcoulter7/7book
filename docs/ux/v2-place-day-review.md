# UX verification record for 7book v2

**Status: BLOCKED for full release verification.** The journeys listed as passed were exercised on isolated services with synthetic photo data. Live provider performance, the held-out release measures, the complete hosted billing journey and some negative and role-specific UX combinations remain unverified.

Scope includes All Photos, batch headers, book workspace, memory board and editor, picker and lightbox, grouped exceptions, activity, book preview, print output and the conversion preview. Applicable standards are PRODUCT-STANDARD, PATTERNS, ACCEPTANCE and the v1/v2 applicability notes in REGRESSIONS, including UX-058 and UX-059.

## Intent and interaction

The customer wants to add the photos from an outing, see their dated memories automatically and get a book they can export. They can correct the place on a photo or move it to another memory. The original capture day stays with each photo. A place correction has a library or book scope. Existing checks, range selection, photo lightbox, map picker, memory title and thought cloud, drag preview, activity overlay and print preview remain the primary interactions. The v2 owner workspace has Photos, Memories and Book. Export guards continue to cover availability, fidelity, cost and consent.

| Entry and role | Action | Observable result and return | Evidence |
|---|---|---|---|
| All Photos, owner | Make book from batch or Add batch to book | Server attaches distinct assets, opens new Memories or returns to the batch | `evals/v2-browser-actions.ts` |
| Photos, owner in a book | Open a photo and change place or capture date | Scoped correction appears in Photos and Memories, Undo in history, close returns to the original photo | `evals/v2-browser-actions.ts` |
| Memories, owner or permitted editor | Select or drag to a place | Day-aware destination preview, source and neighbours move, committed result and Undo | `evals/v2-browser.ts`, isolated editor access checks in `evals/v2-batch.ts` |
| Memories, owner | Open a grouped place question | Reference viewer, checked photos and Use, Choose another, Skip or dismiss | `evals/v2-resolution.ts`, `evals/v2-browser-actions.ts` |
| Memory with incompatible saved picks | Open its pick review | Prior choices remain saved until an explicit compatible set is accepted | `evals/v2-batch.ts`; dedicated visual conflict review pending |
| Book, owner | Open interior preview and export | Eligible place-days have real interior frames. Unplaced photos are omitted and previous exports stay frozen | `evals/v2-batch.ts --render`, `evals/v2-ingest.ts` |
| Restricted conversion draft, owner | Review the draft and the conversion report | Source remains intact. Review uses exact report hash and draft revision before activation. Current draft must pass membership and asset-inventory checks | `evals/v2-conversion.ts --render`; actual 390/1440 preview, export restriction, original title and rendered before/after pages inspected. Self-service entry pending |

## Evidence

| Scenario | Viewport/browser/input | Actual result | Artifact or test | Status |
|---|---|---|---|---|
| Core workspace, actual thumbnails and interior book preview | Chromium 320, 390, 768, 1024, 1440, 1920; Firefox and WebKit 390 | Three owner tabs. Correct counts. No document horizontal overflow or header/tile collision in checked groups. Six zero-violation axe scans (all three routes at 390/1440) | `.local/v2-browser-evidence/results.json`, 24 route PNGs | PASS in tested matrix |
| Cross-day pointer move | Chromium 1440, real motion | Source card shrinks and Café Sunday destination is shown before release. Commit and UI Undo persist | `active-cross-day-drag.png`, `cross-day-drag.zip` and recorded video | PASS |
| Failed keyboard move | Chromium 1440 | Injected HTTP 503 produces error and restores source thumbnail and three memory cards after reload | `active-keyboard-drag.png`, `failed-keyboard-drag.png`, trace | PASS |
| Touch selection, move alternative and scrubber | All three engines at 390, WebKit for move and Undo | Check toggles, correct vertical scrubber with End at last and top tap at first. Touch move and Undo reload correctly | `evals/v2-browser.ts` | PASS |
| Batch creation and attachment | Chromium 390 touch | Both actions operate on the full server-selected batch. New book opens Memories | `batch-actions-390.png`, `batch-book-chooser-390.png`, `batch-and-place-actions.zip` | PASS |
| Scoped correction, picker fallback and date history | Chromium 390 touch and keyboard | Clear blocks inheritance, Resume restores automatic placement. Existing personal place keyboard search and date Undo work. Camera GPS and corrected date provenance display | `book-place-picker-390.png`, `book-placement-history-390.png`, trace | PASS with offline map |
| Grouped exception | Chromium 390 touch | Reference viewer, Use Museum, and Undo restore the unplaced photo and question | `group-place-choice-390.png`, trace. Exact multi-member selection, skip, reject and stale choice checked in domain fixture | PASS for tested path |
| 39 and 523 photo scales | Chromium 390 and 1440, scroll | 39/36/3 and 523/475/91 plus 48 unplaced. Actual decoded representative thumbnails, aspect-aware rows and date headings | `scale-*.png`, `evals/v2-browser-scale.ts` | PASS for sampled geometry |
| Saved choices exceed seven after move | Isolated database and book preflight | All nine intent records survive, export blocks, Undo restores five and four picks, owner resolves compatible selection | `evals/v2-batch.ts` | PASS domain, UI unverified |
| Actual rendered example | Isolated renderer with synthetic original JPEGs | 39-photo test creates 8-page PDF with four post-move place-days. Actual interior frames, cover, closing and frozen snapshot verified | `.local/v2-ingestion-evidence/rendered-39-contact.jpg`, export `46c42978-4607-4f55-9a6d-fadc6d705280` | PASS |
| Background ingestion | Real image service, PostgreSQL, Kafka and renderer, browser closed | 3 of 4 new photos assigned in two memories using existing verified place and deterministic sign evidence. Zero placement decisions on new batch. Real 4-page export | `evals/v2-ingest.ts`, exports `1c29fe01-6678-4375-bc04-a7d065bd1be7` and `489ccd9a-35b7-4fc9-a19d-509a50138877`, `.local/v2-ingestion-evidence/final-plain-contact.jpg` and `final-zip-contact.jpg` | PASS integration, live vision unverified |

Commands and specific outcomes are recorded in [7book v2 progress](../7book-v2-progress.md). Browser test artifacts are local synthetic evidence under `.local/v2-browser-evidence/`. No approved visual baseline was changed. The actual app was run in development mode on an isolated service because the environment declined the production-start command. The development indicator is visible in some captures.

## Review

Independent reviewer `/root/review` reproduced a duplicate manual place ID and a share revocation race, retested the fixes, and examined the initial and corrected browser images and motion traces. Reviewed 24 initial and corrected captures, 16 action trace frames and the large fixture images. The reviewed four-photo and batch/correction/group journeys had no observed P0/P1 visual blockers after the fixes.

| Severity | Rule | Location and reproduction | Evidence and resolution |
|---|---|---|---|
| P1 | Correct scope, stable place IDs | Same label/point selected twice could duplicate a place | Guarded canonical lookup, independent retest and v2 fixture passed |
| P0 | Existing permissions | Editor revoked during a queued placement could commit | Reauthorise after book lock, restrict response to editor, independent retest passed |
| P1 | Visible destination and persistence | Initial cross-day drag appeared to be a no-op if photo IDs were unchanged | Compare destination memory ID, actual preview/commit/Undo retested |
| P1 evidence gap | Loaded gallery | Earlier 390 WebKit full-page image missed Saturday group due to lazy render capture | Scroll, decode and await paint, small-gallery containment fix. Corrected matrix and independent visual retest passed |
| P2 | Touch and keyboard | Native WebKit vertical range displayed horizontally and tap selected wrong memory | Rotate native range in measurable track, explicit v2 label and keyboard orientation. All three engine touch/keyboard assertions passed |
| P1 | Truthful correction provenance | Entry with null capture-day fields showed a date correction for place resume | Compare typed modes and dates, show actual capture correction and camera GPS. Mobile history retest passed |

## Remaining verification

- Held-out precision, comparable human-effort workload, source-specific live cost and production p95 are unavailable without an authorised labelled dataset and live provider credentials. The deterministic fixtures measure neither the proposed 99% nor 90% release thresholds.
- Live regional extracts, Geoapify/Google map pin interactions and authorised Calendar/vision service outcomes are not verified. Deterministic HTTP and local spatial adapters were exercised. No production service calls or charges were authorised.
- The isolated tests do not cover every full acceptance combination for archived or failed assets, paid quota, interrupted upload, large mixed-day drag and cancellation, pending saves or composition, all group choices and picker scopes, and every role across every viewport. Additional full acceptance testing and human release review remain necessary.
- No production cohort has been enabled. Legacy retirement is gated by the compatibility window and release evidence. Existing v1 projects and frozen exports remain available. No obsolete schemas or routes have been deleted.

The v2.1 and v2.2 plans and AGENTS.md were committed separately during the original v2 work. These later release artifacts are preserved. Verification here addresses the original requested v2 plan.

## Final repeat

The stable-revision browser matrix passed all 24 route captures again, this time with all six axe scans across three routes. The background worker was paused during the interaction matrix after the real ingestion proof. The prior attempt returned an actual revision conflict while the worker was active; concurrent edits and stale-worker guards are separately covered by the resolver fixture. The latest active drag and mobile board captures were visually inspected. Updated removal confirmation distinguishes hidden v2 memories from deleted v1 memories; the domain fixture verifies detach/reattach preserves the v2 key and originals. Mixed-day multi-photo movement and Undo passed the domain fixture. The full role, failure and focus matrix remains incomplete.

- The additional owner empty board and group reference focus checks passed, and shared editor/viewer role navigation and status revocation passed at 390 and resized 1440. The editor photographs were inspected. The viewer capture initially preceded its actual shared-photo HTTP response (200), so a final repeat decoded each SVG interior photo before capture and passed at 390 and 1440; inspected both final images. The shared v2 editor now uses the same revision-aware refresh as the owner.
- Conversion preview proof at 390 and 1440 shows the original title, two interior photo frames and context note. Export is disabled until activation. Actual before/after three-page rendering exposed draft title suffix and changed memory accent; both were fixed and rerendered. Old PDF and original file checksums remained unchanged after rollback. The draft inventory and import guards were tightened after reviewing the preview controls. Full conversion conflict UI and self-service entry pending.

- Final independent editor review found a revocation issue in revision polling. The polling now continues during focused edits, defers ordinary content refresh and forces authorization re-evaluation when access is denied. The final real browser test downgraded a focused editor and later revoked a regranted editor without manual reload; editor cards disappeared and viewer authorization was correctly restricted. Independent source re-review reported no remaining P0/P1 in these targeted changes.
- Final conversion preview screenshot has the original book title, distinct Conversion preview state and no Add photos/Share, with usable book settings and actual export block. The before/after converted three-page PNGs are pixel-identical in this one-to-one fixture (`conversion-final-before-after.jpg`); original PDF and SHA-256s remained unchanged after rollback. Browser/print and direct draft inventory guards passed. Customer-facing self-service conversion entry, full split/merge preview and live cohort review remain pending.

## Final local result

Final typecheck, 69/69 unit tests and production build passed. The legacy Calendar and reuse regression, known 39-photo fixture and cohort switches repeated successfully. The actual fixture app, worker and renderer were stopped after evidence collection. Independent targeted review found no remaining P0/P1 in the corrected conversion and shared editor changes. The overall UX release gate remains **BLOCKED** for the broader combinations and live evidence listed above. No screenshot baseline changes, paid live calls, production deployment or legacy retirement occurred.
