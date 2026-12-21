# 7book · Product and engineering instructions

Build for someone making a photobook for the first time. They bring the photos. 7book prepares a complete book they can use as shown, then makes it easy to change one thing they care about. The target is under ten minutes of active effort from starting a book to opening the finished file. Count reading, choosing, paying, correcting and resuming. Track unavoidable waiting separately. Only measured sessions can substantiate a timing claim.

## Before editing

Inspect the current checkout, pending work, applicable instructions and relevant release plans or progress records. Check what actually ships for this role and scope. Preserve work in progress, existing data and existing capabilities. An old screenshot, a proposed plan or a prototype alone cannot establish current behaviour.

For UI, copy, notifications, responsive layout and changes to customer-visible timing, status, counts, permissions, lifecycle, billing or output, read `docs/ux/PRODUCT-STANDARD.md`, relevant `docs/ux/PATTERNS.md` and `docs/ux/REGRESSIONS.md`. Use `$7book-ux-design` before editing, `$7book-ux-implement` while building and `$7book-ux-verify` before completion. Use `$7book-ux-review` for reviews. Apply `docs/ux/ACCEPTANCE.md`. For genuinely invisible changes, explain why and run the relevant engineering tests. Screenshots are unnecessary for those changes.

### Design the whole task

Answer these in brief task notes. For a larger feature, use `docs/ux/REVIEW-TEMPLATE.md` and include an entry and return path per affected surface. Resolve ordinary design decisions from evidence and existing patterns. For a small fix a few lines are enough. Do not require a separate design document or another approval for routine work.

1. **Intent.** Write the customer's question in their own words. Where are they when it arises? What would they tap first? What outcome would convince them it worked?
2. **Necessity.** Can 7book handle this safely? If yes, make it automatic and correctable. If a person must decide, put the smallest useful choice beside the affected object. Identify any genuine consent or safety boundary.
3. **Reachability.** Trace the current task in the app, including adjacent screens, direct links and notifications. Find the closest working interaction and all consumers of the same action. Record what to reuse, move or remove. Every retained capability needs a discoverable entry. Justify role or scope differences.
4. **Round trip.** Map entry → action → visible result → return. Specify cancellation, Undo, saving, reload and what happens if the item moves, disappears or loses access. Trace the read, write, background refresh and resulting book or file. Avoid parallel sources of truth. Keep changes within the requested task.
5. **Proof.** Define observable success, a likely failure and a neighbouring regression before coding. For a defect, reproduce it and add a failing assertion first. Record any extra required interaction introduced on the ordinary path and eliminate avoidable ones.

**Before adding a control**, decide which of these applies.

| What the customer needs | Default treatment |
|---|---|
| A safe, repeatable result with a clear best choice | Do it automatically. Show the outcome and a way to correct it. |
| A personal preference about visible content | Offer it at the content. Preserve the deliberate choice. |
| A recoverable failure | Retry safely. Keep work intact and give one precise recovery when intervention becomes necessary. |
| A cost, permission, destructive change or loss of fidelity | Show the real scope and consequence at the point of decision. Get the required consent. |
| A technical setting for how 7book delivers the service | Keep it out of the customer path. Preserve legitimate operator access. |

For cross-screen features, record a short table with one row per entry point. Include the role and scope, the user's first action, the command or link, the visible result, the return path and a test. Include the reverse path where users will look for it. Start with the primary path, then implement alternatives and exceptions. A new button that opens a disconnected screen is incomplete.

**Navigation example** — “Where did this photo end up?” Put **Page 8** on the photo. Open its actual frame in this book. Offer a chooser for multiple appearances and **Use in book** for an eligible unused photo. From the frame, open the photo, place or dated visit. Back restores the frame and zoom. Verify with a repeated venue, a second book using the same photo and a changed page number.

**Service example** — “Have my photos started processing?” Follow a new upload, a provider return and a reopened book to the same batch. Read the real stage. If approval is pending, put the quoted cost and action there. Check the updated balance and show when it is safe to leave. Retry from two tabs, change the quote and disconnect mid-transfer. Verify one authorised charge, accurate counts and return to the intended draft.

## Latest-only development policy

7book maintains one current product implementation. Product release numbers belong in release history, plans and changelogs. A release changes the application; it does not add another application.

- Never introduce release-number-based runtime configuration, including switches for upcoming milestones. Never maintain duplicate UX implementations or enrol owners into historical product versions.
- Replace superseded implementations completely. Remove obsolete code, configuration, tests and active documentation together. Preserve historical release evidence and necessary migration history.
- Migrate existing data safely as models change. Preserve privacy, permissions, user intent, data integrity and immutable historical outputs. Never invent consent or silently resolve ambiguous editorial decisions.
- Keep behaviour-based configuration for genuine operational and product requirements, such as authorised provider access, temporary service pauses, pricing, privacy and consent.
- Keep architecture proportional to the current product. Integrate every feature into the existing experience and navigation.
- Every significant UX change requires real browser verification and visual inspection. A passing build alone does not establish feature completeness.

## Current book rules

Do not add live Calendar sync. Use supported exports and update affected guidance and tests together when a contract changes.

- Start with photos. After any required approval, a healthy upload leads to a usable proof and export with zero required edits. Keep **Photos · Memories · Book**. First ready open goes to Book. Honour explicit destinations and resume. No forced setup, automation choices or review queues. Offer at most one useful optional correction on the proof per input revision. Respect Skip.
- One memory groups one book's photos by canonical place and local capture day. Never create a second memory because a visit paused and resumed on the same day. Missing either keeps the photo outside memories and print, always reachable in Photos. Never invent facts. Across memories, change place through the existing command and preserve each source day. Preview resulting visits. Dates are edited separately. Within a memory, reorder only. An ordinary swap stays inside that visit. Never require regrouping.
- Respect manual choices, cleared places, reviewed sets, notes and crops through retries and regeneration. Fill remaining automatic slots with diverse distinct shots, up to seven per memory. Every included eligible visit needs a real interior photo on its own page or pages. Use small place and date captions. Cover and map do not satisfy coverage. Explain unresolved omissions without blocking a valid book.
- Personal context is optional, permissioned and removable. Use supported exports for Calendar. Keep raw evidence and private aliases out of shared responses, print, analytics and public search. Search in scope first. Distinguish sending a finished copy from granting project access, including outtakes and later additions where applicable.
- The owner can import place details independently of photos, books or credits. **Use across my library** is the primary explicit consent for existing and future owned photos and drafts. Preserve recorded narrower grants, separate Maps activity permission and photo-processing approval. Context updates never charge for reassessment; recheck ownership, permission revision, lease and user decisions before applying changes through the shared placement command.

## Interaction rules

- Follow the rendered `7book-v2.2-walkthrough.html` as the mandatory visual and interaction reference. Verify SHA-256 `edcf3c5d6c284537fa490d083c8bb1cca3025659b0f73d33f4bbb036b56e2696`, open and operate it in a browser before changing UI, and compare with the real app under the reference-fidelity requirements in the relevant implementation plan. Preserve real authorisation, cost, accessibility, edits, print fidelity and account consent above any demo behaviour. For a new state use the nearest reference pattern, document the adaptation and prove its return path. Keep test assets and demo logic out of the app.
- Keep modern retro typography, warm paper, plum ink, restrained accents, tactile controls and approved motion. Use the full-width plum header with **My books · All photos · Your places · Reports**, destinations on a second row at 800px and below, and compact contextual activity/profile actions. Keep local book tabs distinct. Prioritise photos. Keep one strongest next action, short verb-led labels and details on demand. Before finishing, read every changed string in context. Remove instructions that repeat a label. Name the affected object, preserve useful counts, and replace generic errors with what happened and what the person can do next. Explain cost, risk and consequences explicitly. Keep service configuration and diagnostics out of customer controls.
- Edit titles in place. Autosave, retain unsaved work on failure and protect it from stale responses. Keep personal notes and regeneration in the memory's thought cloud. Reposition crops directly on the proof after an explicit Crop action. Keep reading and editing gestures distinct. Avoid extra forms, coordinate sliders, inspectors, save buttons and duplicate controls where direct editing works.
- Use one action and vocabulary across equivalent surfaces. Keep links in the current scope. Resolve page links from rendered occurrences. Restore query, selection, scroll, strip, page, zoom and focus. A stale target needs a safe path back. A place opens its visits, a day opens photos for that day and a memory opens that specific visit. Background work must never steal focus or discard input.
- In galleries, tapping opens a photo unless selecting. Use the shared check for temporary selection, separate from membership, lasting picks, rendered pages and processing. Use the walkthrough's square checks, butter selected state and plum selection toolbar across the account, book, reuse and memory selection views. Lasting memory picks keep their established controls. Support additive ranges, group selection and explicit hidden counts. Keep search, filters, grouping and sort independent. Browsing cannot reorder print. Use stable IDs and consistent server totals.
- Drag shows the destination, moving neighbours and insertion before release. Support cancel, rollback, Undo and equivalent keyboard and single-pointer actions. Target WCAG 2.2 AA. Keep one stateful expansion control, directional arrows only on overflow, accessible names, visible focus, touch alternatives and reduced motion. Use compact aspect-aware rows, stable media sizes and measured virtual rows. Avoid overlapping headers, clipped controls and accidental nested scrolling.
- Start authorised work automatically. Use real batch stages, trustworthy counts, safe-leave guidance and nonmodal Activity. Retry transient failures automatically. Show the next fix where needed. Validate permissions, scope, impact, price and revision on the server. Require deliberate approval of changed costs and irreversible actions. Retries cannot double-charge. Preserve originals and frozen exports. Preview, warnings and downloads must agree on pages, crops, dimensions and text.

## Verify before claiming completion

Review from a first-time user's starting screen with no developer shortcuts. Can someone find the feature without being told its name? Do they understand its scope and how to undo it? Confirm the result wherever else it appears. Check the normal journey with the feature untouched. Test a person correcting automation and a background update arriving mid-edit. Fix issues you find in the affected flow and repeat it. Record any behaviour that still needs observation with real customers.

Run applicable build, typecheck, unit and integration checks. Exercise the changed journey and its neighbours in the real app on isolated, representative data. Follow the acceptance matrix, including the full matrix for shared or core changes. Inspect screenshots, keyboard, mouse, touch, reduced motion, reflow and accessibility. Check geometry and counts automatically. For movement capture before, during and after. Test empty, busy, failure, recovery, cancellation, access boundaries and persistence after reload as applicable. Open the actual output when affected.

For UI refinement compare matching reference, previous app and final states at 1440×900 and 390×844, plus the 760/761 and 800/801 boundaries and the full core matrix. Record geometry, computed styles, motion, entry, return, intentional differences and retest in the comparison index. Unexplained material differences are FAIL; missing evidence is BLOCKED. Preserve the original walkthrough, established baselines and independent review process.

Record commands, inspected evidence, results, independent review or self-review, and gaps in the review template. Separate simulated checks from real integration. Fix failures and rerun. Never weaken tests or silently approve baselines. Report missing required verification as **BLOCKED** and failed checks as **FAIL**. P0/P1 block completion. Fix P2 or record explicit owner acceptance. Cite the route, role, state, reproduction and violated rule. Flag lost edits, inaccessible or misleading interactions, unsafe disclosures, incorrect charges, broken print, lost direct editing or invisible drop destinations. Keep unrelated issues separate. Add reproduced regressions with a proving test.
