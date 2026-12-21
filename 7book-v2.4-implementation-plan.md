# 7book v2.4 — The intelligent editor

**Implementation plan · 21 December 2026 · Incremental to v2, v2.1, v2.2 and v2.3**

> I want to open a book that already feels thoughtfully edited. If I need 40 inside pages, I want to see exactly what fits before I change anything.

## 1. Release contract

Ship two connected capabilities. **The whole-book editor** chooses photographs and layouts in the context of the surrounding pages and the complete book. **Book length** lets someone change how much space the story gets. Both use the same production layout, the same protected choices and the same export path.

**The default experience** is still Add photos → approve any actual cost → open the prepared book → export. No new setup screen, mandatory style choice, editorial review, page budget or extra processing charge. Keep the goal under ten minutes of active work. The customer’s first meaningful result is the book.

**The optional experience** is Book → **Size & layout** → **Book length** → see the actual proposed book → **Apply changes**. A single Undo restores the previous composition. Preserve the existing cover, map, layout, per-visit limits, photo framing, captions and closing controls.

### 1.1 A result worth shipping

Thirty restaurant visits each contain a strong photograph of the same couple across a table. The current local selector may reasonably lead with that composition thirty times. In a better book, the first visit establishes the setting. A later spread pairs a candid photograph with a detail of the meal. Another visit gets a full-page portrait. A distinctive night view closes the final visit if it belongs there. A recurring pose deliberately kept by the owner stays exactly where chosen.

Use the best available photographs from **every included eligible visit**. A different picture must earn its place. If the only acceptable photograph of a visit repeats a familiar pose, use it. Do not manufacture variety at the expense of the story.

### 1.2 Authority and boundaries

| Source | Apply in v2.4 |
|---|---|
| `7book-v2.2-walkthrough.html` | Mandatory visual and interaction reference. Open the bundled copy in a real browser before UI work. Keep it unchanged. It demonstrates the existing settings, proof and edits. This plan defines the added length control. |
| v2.3 §§2.4–2.6, 8.3–8.4 | Continue its prototype fidelity requirements, horizontal account header, responsive proof, register of features and visual comparisons. Retain account-wide context consent, revocation and owner isolation. |
| v2.2 §§5–8 and T17–T19 | Retain exact photo-to-page navigation, partial pins, manual sets, automatic collages, every saved format, cancellation, Undo and frozen exports. The staged settings transaction here supersedes conflicting immediate-save examples for these controls. |
| v2 and v2.1 | Retain the shared placement command, one book + place + local day per memory, diverse automatic choices and combined evidence. Only authorised, resolved membership enters the editor. |
| Current checkout | Verify current code, active migrations, rights, tests and print rules. The inspection points in §3 refer to the supplied 0.6.20 snapshot. Prior plans may still be in progress. Reuse working equivalents. |

The editor never changes places, dates, membership, visit order, privacy scope, assessed quality or source files to improve a score or fit a target. Keep every visit on its own page or pages. Facing pages may belong to different visits. Do not build a trip layer, new book designer, image generator, face identifier, story writer, print checkout, vendor pricing service or new review queue.

## 2. The customer experience

### 2.1 Keep the book in front

Keep the walkthrough’s paper background, plum header, local **Photos · Memories · Book** tabs, dominant proof, pager, frame thumbnails, edit tray, page strip and export action. Preserve two facing pages on desktop and the active page on mobile. The current entry is **Size & layout** on desktop and **Size** on mobile. Both open the same **Book settings** surface.

Insert **one labelled selector** directly beneath **Book size**. Keep the current preview at the top. Retain **Page layout**, **Max photos per visit**, **Photo framing**, cover and captions in their existing order. Keep other authorised book options discoverable. Use one dialog or mobile sheet, with Cancel and Apply changes, no nested modal. Only Custom reveals a numeric input. Do not expose a scoring mode, AI toggle, slider for variety, colour theory, page density or “optimise now” action.

Example with illustrative values from one hypothetical book. Always populate the controls from real validated plans.

| Book length | Behaviour and display |
|---|---|
| **Compact · 40 inside pages** | Prefer a shorter complete book. Use useful collages and fewer optional pictures where quality and coverage hold. |
| **Recommended · 68 inside pages** | Default for new books. Balance storytelling, photographic quality, repetition and space without a target. |
| **Detailed · 104 inside pages** | Give strong secondary moments and carefully framed pictures more room. Stop when extra pages add little. |
| **Custom…** | Reveal **Inside pages** and an editable whole number. Initially use the current count. Preview the requested total or offer verified alternatives. |

These numbers are examples. Never hard-code them or promise that the modes must differ. Collapse only genuinely identical compositions into one useful option while preserving a saved preference. Two options with the same count may still have different editorial choices. Keep those distinct. If all choices lead to one valid layout, show the actual count and a short explanation when needed. Do not invent blank pages to make the selector look useful.

**Counting decision.** The length control uses inside pages, matching the current print guidance. Count every actual page except the enabled front cover. Include the map, all places directory pages and the closing page when enabled. One panorama uses two inside pages. In the preview say **40 inside pages · 41 PDF pages** with a cover. Without a cover, a single count suffices. Keep page numbers in the viewer, links and downloads tied to the actual exported sequence. Reuse the same counting helper everywhere. Physical book size, inside length and maximum PDF size in MB are independent settings. Preserve the current printer advice separately. Do not convert advice into a universal hard limit or quote a price without a real provider.

### 2.2 A trustworthy preview

1. Open settings at the current book revision and selected frame. Show the current composition immediately. Stage size, length, layout, framing, per-visit limit, cover, captions and applicable page toggles together. Never write on a keystroke or a tentative selection.
2. Reuse the current preview thumbnail. Show the proposed active spread and counts as soon as verified. If the previous selection no longer appears, show its changed visit and offer **View photo**. For material changes offer **See changes** in the same surface, with changed spreads, additions, removals and print warnings on demand. Back retains the draft settings.
3. Use one short impact line when useful, such as **12 fewer photos · All 26 visits kept**. Compare actual distinct interior picks and visits. Count a moved frame as retained. Do not imply that all library photographs were selected. Keep the current committed book and earlier files intact.
4. Apply only the latest valid proposal. Preserve the selected asset, occurrence, side, zoom where still valid, scroll and keyboard focus. If the asset has disappeared, show **This photo is no longer on a page** with **View photo**. Never land on an unrelated frame that inherited its number.
5. **Cancel**, Escape or closing the sheet discards the proposal. **Apply changes** commits one version and one Undo operation. Undo restores the exact prior settings, picks, hero, cover, layout and crops when still authorised. Use the existing conflict-safe history if later edits intervene.

### 2.3 Copy and edge states

| Situation | Visible response | Behaviour |
|---|---|---|
| New healthy book | The ready proof | Recommended runs automatically. No toast asking the owner to approve the editor. |
| Planning | **Updating preview…** | Keep the last good preview marked as such. Cancel remains usable. Prevent applying stale results. Debounce valid changes, discard older responses and announce settled results. |
| Empty, zero, fractional, negative or invalid input | **Enter 1 or more whole pages.** | Keep text editable. Do not start a job or silently round. Protect against overflow and unbounded allocation. |
| Proven lower bound above request | **All 42 visits need at least 42 inside pages.** | Include fixed pages in the actual bound. Offer a verified count, for example **Use 46 pages**. Claim a precise minimum only when proved. |
| Gap between supported counts | **We can fit 38 or 40 inside pages.** | Offer both verified choices. A tap stages a new Custom target. Apply remains a separate confirmation. |
| Request exceeds a proven maximum | **These photos fit up to 52 inside pages.** | Offer the verified upper option. No padding, repeated photos or invented visits. |
| Search ended without proof | **We found a 42-page option.** | Offer a verified result, **Keep current book** and an appropriate retry. Never claim a minimum, maximum or impossibility on an incomplete search. |
| Protected edit conflicts with an option | **This change would remove a photo you kept.** | Preserve the edit. Offer a compatible count or return to the relevant visit. Never unpin on the customer’s behalf. |
| Offline, failed or superseded | **Preview couldn’t update.** or **This book changed.** | Keep the last safe proof, preserve the staged request and offer Retry or Refresh preview. A newer valid request supersedes an older failure. |
| An applied Custom target stops fitting | **40 requested · 42 inside pages now** | Keep the requested target. Show the safe, complete draft and the verified options. Require an explicit choice before exporting a different length. Do not block other books or existing downloads. |

### 2.4 Entry and return paths

| Starting intent | Action and result | Return and proof |
|---|---|---|
| “Make my book.” | Upload through the unchanged v2.3 journey. Open the automatically edited book. | Export immediately if the normal checks pass. E01, E16. |
| “Make it shorter.” | Size & layout → Book length → Compact or Custom. Preview the changed spread. | Apply or Cancel, then return to the selected occurrence. E07–E10. |
| “Keep this one.” | Existing frame or photo action pins that picture. A swap stays in the same visit. | Keep the replacement, suppress the displaced pick as appropriate, recompute free slots and offer Undo. E04, E11. |
| “Why this photo?” | Use the existing on-demand photo details. Give one supported reason, such as **A different view from the previous page**. | No scores, inferred emotions or identity disclosures. Back restores the frame. E02, E05. |
| “My book changed.” | Owner Activity → updated book or relevant visit. Explain only a meaningful visible change or unresolved length issue. | Respect the current role. Show the real count, preserve edits and restore the previous location. E12–E14. |

## 3. Where to integrate

Before coding, trace one asset through the real branch from assessment to a downloaded page. Confirm which of these interfaces remain. Record any replacement in the progress file. All paths below are relative to the repository root.

| Snapshot location | Existing behaviour and consequence |
|---|---|
| `packages/domain/memories.ts` and `packages/selection/index.ts` | `reviewData`, `suggest`, `stacks` and `validateSelection` already serve local curation. Reuse the validated rules. Add a pure way to enumerate alternative legal choices for each visit. Calling the current selector once per memory cannot achieve whole-book editing. |
| `packages/selection/curation.ts`, `packages/domain/curation-state.ts` and `curation.ts` | The shortlist and comparison results are memory-scoped. Reuse compatible cached results. Keep local comparison keys separate from the book plan key. Handle late ballots as invalidations. |
| `packages/ai/editorial.ts` | Existing versions expose different quality components, shot types, uncertainty, scene tags and technical flags. Adapt each supported version. Compute actual palette information separately from light and colour quality. |
| `packages/domain/book-audience.ts` and `books.ts` | Audience criteria filter cover candidates. `loadBook` reads accepted selection rows in position order. Keep that reader authoritative after publication. The planner also needs authorised alternatives before selection. |
| `packages/domain/memories.ts` and `books.ts` | `setBookPickTarget`, `savePicks` and `refreshAutomaticPicks` can rewrite choices and modes. Do not call them repeatedly while exploring layouts. Audit every worker and mutation that can replace selected rows. |
| `packages/book/layout.ts`, `types.ts` and `formats.ts` | `layoutMemory` chooses actual frames and can reorder a panorama companion. `layoutBook` adds cover, map, variable directory and closing pages. Extend these shared primitives to accept validated layout decisions. Never estimate final pages by dividing photos by a constant. |
| `apps/web/app/projects/[id]/BookPreview.tsx`, `BookPages.tsx`, `BookCrop.tsx` | The snapshot changes several settings immediately. Use the existing proof and current v2.3 controls with one staged settings command and one committed response. Reuse keyboard, gestures, history and frame navigation. |
| `packages/domain/books.ts`, `packages/book/PrintPage.tsx`, `apps/renderer/main.ts` and `apps/renderer/pages.py` | Keep `sceneForBook`, preflight, shared views, preview hash, immutable snapshot and actual downloads on one version. A browser-only layout cannot ship. |

### 3.1 Hard constraints

Enforce these before comparing any editorial scores. Run them again against the actual rendered scene.

- Derive coverage independently from the authorised included place-day memberships. Every eligible included visit needs at least one real interior frame. Unplaced, undated, removed, explicitly excluded or inaccessible assets cannot fill gaps. Preserve intentional omissions. A cover, map pin or directory thumbnail never satisfies coverage.
- Keep each visit’s distinct photo count within its effective 1–7 limit. Honour smaller project and visit limits, stack decisions and the current duplicate policy. A lone valid shot is enough. A spanning photo counts once. No frame crosses a visit boundary except the two halves of the same within-visit panorama.
- Preserve deliberate choices. A fully reviewed selection fixes its membership, intended order and hero. A partial pin protects only the chosen assets and explicit position constraints. Fill remaining slots automatically. Keep manual omissions, cover, notes, captions, crops, focal choices, frame swaps, position changes and stack overrides. Never convert manual intent into a soft penalty. Handle explicitly incompatible edits as a visible conflict.
- Preserve the owner’s visit order and intended chronology. Opening and closing choices come from the actual first and last visits. A person selected for the cover stays a cover constraint. A shorter plan must retain a saved cover even when that photo leaves the interior. Resolve the cover separately against still-authorised, eligible project assets if permitted. Where the current contract requires an interior pick, protect that pick too. Recheck audience and export rights at publication. Do not silently turn this into an interior filter.
- Honour Fit and Fill, one-per-page and automatic layouts, enabled sections, binding, text bounds, real dimensions and existing print policies. Keep every mandatory warning or acceptance. Avoid new avoidable strong warnings. A weak singleton may require a smaller frame or a truthful warning. It cannot be omitted to improve the score.


## 4. The whole-book editorial engine

### 4.1 Inputs and module boundaries

Keep domain reads, permissions and publication in the existing application services. Put deterministic ranking and combination logic in a pure TypeScript module alongside selection. Put geometry and layout enumeration in the shared book package. Suggested names below describe responsibilities. Prefer compatible functions already on the branch.

| Stage | Input | Output |
|---|---|---|
| `readEditorialInputs` | Owner or authorised editor, project, expected revision and proposed settings | Immutable ordered visits, eligible candidates, protected choices, compatible feature versions, current accepted plan, section settings and scope fingerprint. |
| `buildVisitOptions` | One visit and its protected state | Diverse legal ordered pick sets, candidate leads, layout constraints and reasons. No writes. |
| `enumerateVisitLayouts` | Ordered set, actual book dimensions, starting side, text and framing | Renderable recipes, actual pages, frame summaries, crop retention, warning profile and outgoing side. |
| `reachableLengths` | Section counts and compatible visit layouts | Reachable inside counts, example paths and completeness status. Preserve this independently of editorial pruning. |
| `composeBook` | Reachable options, policy, any exact count and current proof | A deterministic sequence of visit choices with cover, protected state, rationale, count and score breakdown for internal testing. |
| `validateBookPlan` | Winning path and full proposed settings | The canonical scene, coverage comparison, changed assets, counts, warning delta and proposal identity. Validate again on commit. |

Represent a book plan as typed data. Carry the project, input fingerprint, policy and layout versions, setting intent, ordered visit keys, ordered picks, pin and hero state, stable asset IDs per frame, per-visit page partitions, any spanning treatment and final scene hash. Store reasons as short typed codes with evidence references. Never accept arbitrary crop coordinates, scores, permissions or membership from a client-supplied plan.

### 4.2 Use the signals 7book already has

| Signal | Editorial use | Guardrail |
|---|---|---|
| Quality, technical flags, uncertainty, impact and moment or timing | Keep a technically sound baseline. A clear expression, telling detail or decisive moment can beat a slightly sharper repeat. | Normalise by supported model version. Missing evidence is unknown. Do not label emotions or assume an event’s significance. |
| Variant keys, image hashes, stack overrides and compatible embeddings | Identify near-duplicates, repeated compositions and repeated visual themes across separate days. | Reuse established stack rules. Semantic similarity alone does not prove a duplicate. A repeated landmark on a different day still needs coverage. |
| Shot type, scene tags, capture time and aspect | Distinguish establishing views, medium shots, portraits, groups and details. Prefer complementary roles. | Keep meaningful sequences in order. No fixed template such as “always show food after a portrait”. |
| Existing authorised person tags | Track who is prominent across the book. Prefer a strong alternative featuring someone underrepresented when the opportunity exists. | No new identification, face matching, demographic inference or forced quotas. A crowd shot is weak evidence of prominence. Unknown names stay unknown. |
| Owner actions | Explicit keeps, corrections, reviews and omissions have their existing meaning. A personal note or favourite can favour an otherwise comparable candidate where permitted. | Never mine private text, Calendar or Timeline for emotional value. A technical score cannot undo an owner choice. |
| Colour and brightness | Optionally derive a small exposure and colour summary from existing authorised thumbnails to compare facing pages and adjacent spreads. | Keep versioned, local and cheap. A quality axis named `lightColour` is insufficient. Preserve original colour. Disable this term when inputs are absent. |
| Physical prominence | Measure actual displayed area, crop loss, frame position, bleed and recognisable subjects when safe data exists. | Evaluate the rendered geometry. A database hero can differ from the first or largest printed picture. |

Reuse authorised cached analysis. No extra charge, model call, new Google query, location lookup or required personal context for editorial work. Derive lightweight local features once per eligible asset revision when warranted. Cache in the correct owner scope. Do not use out-of-scope assets to influence ranking. Omit missing components and renormalise. Fall back to the validated v2.3 choices if evidence is sparse or the new service fails.

### 4.3 Generate useful alternatives

1. Read eligible candidate summaries for all included visits. Preserve complete protected sets even when a shortlist would normally exclude them. Include the current accepted set as a stability candidate and a safe coverage option. Use the existing exclusion and validation rules.
2. For each permitted distinct count, propose alternatives seeded by the local winner, strongest compatible wide shot, strongest candid or portrait, a detail, a different time within the visit and a credible underrepresented person or subject. Add leave-one-out replacements for a repeated lead. Include different assets in competing alternatives. Keep chronology unless an existing permitted lead or layout choice changes visual emphasis.
3. Keep meaningful alternatives for different geometry, crop, note, subject and shot profiles. Initial engineering budget for profiling — up to six distinct automatic sets per pick count, plus protected, current and reachability-critical variants. Make budgets internal, measured and versioned. Do not truncate locked members or discard the only route to a target previously verified for these inputs.
4. Generate legal page partitions and layouts for **both** starting sides through the same geometry functions used for print. Cache reusable geometry separately from absolute page numbers. Record actual first, last and largest visible frames and how the layout ends. Preserve alternatives with different lengths and different boundary images.
5. A shortlist is a performance choice. Keep a way to expand it for an unresolved Custom count. Record which searches are complete. A missing candidate in a shortlist cannot prove the original book cannot achieve a length.

### 4.4 Score the book the customer will actually see

Score each valid path after layout. Use the first and last visible images, largest frame, total frame area by subject, layout density and the facing images. A panorama is one photographic moment across two pages. A cover or directory repeat is distinct from an accidental interior repeat. Exclude decorative directory thumbnails from photographic diversity metrics.

**Starting evaluation policy** — tune on held-out examples. Scale components to 0–1 with higher values better. Treat these as proposed internal weights to validate.

| Component | Weight | Computation |
|---|---:|---|
| Photographic and print quality | 25 | Average per-visit technical quality, moment and legibility with a prominence-weighted check for weak large images. Normalise by visit so dense memories cannot dominate. |
| Variety within this book | 20 | Penalise close visual repetition across the previous two spreads, with extra weight on dominant images. Track book-wide concentration of repeated poses, motifs and shot types. Reward genuinely different viewpoints. |
| Pacing and sequence | 15 | Reward readable changes in scale and density, continuity within a sequence and a strong opening and ending. Penalise long unintentional runs of the same composition. |
| Meaningful coverage | 15 | Reward complementary details and owner-signalled significance. Use diminishing returns for additional pictures of the same subject. Place-day coverage remains mandatory regardless of score. |
| People across the book | 10 | Compare visible representation with the opportunities among viable tagged candidates. Reward relevant first appearances and strong underrepresented portraits. Cap repetition rewards and account for group context. |
| Facing-page composition | 10 | Evaluate visual weight, subject placement near the binding, exposure and compatible or deliberate contrasting colours. Keep this below quality, intent and narrative. |
| Stability | 5 | Prefer the current valid selection, placement and crop when alternatives are close. Penalise unnecessary churn outside the changed region. |

For the common set of applicable components, use `Q = 100 × sum(weight × component) / sum(weight)`. This gives a score from 0 to 100 for the preset rules in §5.4. If no evidence is usable, publish the safe validated baseline. Track which components are absent. An untagged book incurs no people penalty. Guard against a candidate hiding low-quality evidence by dropping a component. Use a consistent applicability mask within the comparison and neutral handling of missing individual features. Compare with the last valid local baseline under identical hard constraints. Do not sacrifice a material amount of technical quality for novelty. Calibrate an allowed quality band against the existing score scale and print risks on a development set, then fix it before evaluation.

For an implementable first pass, use a decaying recent list of visual signatures plus aggregate counts for the whole prefix. Record recent adjacent spread summaries, area-weighted people and motif counts, density runs and the first and current last images in each retained state. Recompute the final score over the complete, realised scene. Precisely re-evaluate the best few paths with full-book statistics. Try a bounded second pass of same-length substitutions or paired changes to repair a repeated motif at distant pages. Preserve feasibility and recheck geometry after every accepted substitution. Avoid all-pairs analysis of the raw library.

**Tie-breaking.** Prefer protected continuity, fewer new strong warnings, less unintended crop loss, fewer changed selections, then canonical visit and asset IDs, page partitions, treatment and stable recipe IDs. Use consistent numeric precision. Identical facts, version and initial state must produce the same composition across retries and machines. No random reshuffle on open.

### 4.5 Prove that the context matters

Create two test books with the **same middle visit**, local ranks, alternative layouts, dates, people data and length. Give the middle visit exactly one available photo slot. Its available lead photographs are a strong portrait and an equally good establishing view. Surround it with portraits in one book and wide shots in the other. Expect the middle lead to change for a recorded contextual reason. Pin the portrait and repeat. It must stay. Then hold the two neighbouring spreads fixed and change only more distant subject repetition. Use an equal-quality tie case that requires the whole-book term to change the decision.

Run a separate control with a perfectly repeated family pose the owner intentionally selected. The correct result is deliberate repetition. Editorial improvement is judged on avoidable repetition and preference, never on the elimination of recurring people or places.

## 5. Book length and layout

### 5.1 Count what will be printed

Keep a single helper derived from the validated scene and section roles. Return the breakdown with every proposal. In the supplied implementation the model is

`inside = map pages + directory pages + all visit pages + closing page if enabled`

`exported = inside + front cover if enabled`

Verify `exported = scene.pages.length` and the matching number of exported page images. A spread contributes two pages, a full-page photograph one, and a three-frame collage one. Distinguish unique selected photos from visible frame count and physical page count. Do not use file size to predict any of them.

- Map disabled contributes zero map and directory pages. In the snapshot, map enabled contributes two map pages and a separate directory of at least two pages, growing in facing pairs. Run the real pagination after text, format and eligible places are known. Do not treat it as a constant two- or four-page cost.
- With the supplied side rule, page at zero-based index `i` is right when `(i + Number(includeCover)) % 2` is 1. The first inside page is left with or without a cover. Always call the real side helper. Do not infer side solely from the PDF page number.
- Respect the renderer’s short edge rule. Below 425 points a normal collage has at most three frames, otherwise at most four. The true number can be lower because of aspect, retention, notes, captions and Fit. The seven-photo limit applies across the visit. One-per-page never forces a collage.
- Keep existing legal single, inset, full-page, collage and panoramic treatments. A panorama must begin on a valid left page and continue seamlessly on the right. Account for a companion placed before a panorama. A smaller target may turn an automatic feature into a legal single or collage if all constraints survive. No blank parity page.
- Preserve the existing PPI checks, including the snapshot’s warning tiers below 300, 200 and 150 PPI. A strong warning and a hard print block have distinct meanings. Preserve notes and their established display rules. Do not create new hidden, truncated or displaced required text just to fit a count.
- Do not invent an even-page constraint, vendor minimum, price or binding restriction. Honour any confirmed rules in the current checkout and surface existing provider guidance separately.

### 5.2 Extend the renderer once

Refactor the existing visit layout into a deterministic enumerator and a renderer for a chosen **recipe**. A recipe names the ordered eligible IDs, page partitions, frame treatment, side, fit and valid focal intent. Reuse the current split, text measurement, gutter, crop, panorama and print functions. Pass the chosen recipe through the actual scene builder. Validate that every locked placement fits the requested dimensions. Do not falsify photo scores, erase notes or rely on a hero ID to force the first frame.

Include the current automatic layout as a legal option. Add intentional alternatives such as a compact three-frame page, a two-frame page plus a feature, or single pages when permitted. Enumerate legal splits for up to seven picks. Never mix visits in one collage. Store stable references and versioned choices so that reopening a book produces the same pages. Always rebuild final numbers, actual face order, captions, map artwork and links from the composed scene.

### 5.3 Separate reachable counts from creative ranking

The length question is exact for an enumerated set. The artistic choice among feasible books can use a bounded search. Keep those guarantees separate.

**Pass A — reachability.** For each visit, precompute valid alternatives by incoming side and page count. Use dynamic programming over ordered visits, consumed inside pages, current side and any other state that changes future layout legality. Store at least one reconstructible path for every reachable total. Retain protected requirements in every path. Use bitsets or compact backpointers where appropriate. Calculate suffix reachability to rule out paths that cannot complete a Custom target.

```text
prefix = countActualMapAndDirectory(settings, visits)
frontier = { (prefix, sideAfterPrefix) }
for visit in orderedIncludedVisits:
    next = empty
    for state in frontier:
        for legalRecipe in options(visit, state.side, state.layoutConstraints):
            out = advance(state, legalRecipe.actualPages)
            retainReachableStateAndWitness(next, out, state, legalRecipe)
    frontier = next
totals = addEnabledClosingPage(frontier)
```

Count the cover only when reporting exported totals. If a renderer change makes section length depend on selections, carry that dependency in the state or solve separately for each valid section configuration and revalidate. A changed directory or incompatible candidate invalidates the witness. Do not count hypothetical recipes that fail strict validation.

**Pass B — editorial choice.** Preserve the reachability witnesses. Search only paths that can finish at the selected count when Custom is active. Keep alternative histories with distinct lead images, recent layouts and subject exposure. A starting internal budget is eight histories per active count and side for small books, then benchmark. For long projects use a bounded set of promising counts, a rolling frontier, cached layouts and a constrained second pass for the chosen totals. Always retain a validated fallback for each offered count. Compare editorial value across actual complete books. Do not claim a global aesthetic optimum from a bounded search.

**Pass C — final proof.** Reconstruct the winner. Run the real full scene, coverage, crop, authorisation and print checks. Verify the expected count and fingerprint. If one path fails, try other witnesses at the same count. A failed path cannot prove a missing count. Treat the search as incomplete unless all legal paths are accounted for. If the planned count drifts, discard the proposal, refresh dependencies and recompute. Never trim the rendered file to match a label. Persist only a validated composition.

### 5.4 Select the right trade-off

Use comparable quality values across lengths. Normalise contributions by visit and spread. Giving every added photo a positive point will make Detailed win every time. A large portrait can be better than a crowded page. Penalise gratuitous whitespace and repeated content while rewarding useful space for distinct moments.

| Mode | Initial decision rule |
|---|---|
| **Recommended** | Find the best eligible editorial score over considered complete plans. Within a provisional two-point band on a 100-point scale, prefer the shorter book if print risk, meaningful coverage and stability are equivalent. Keep the baseline when differences are negligible. |
| **Compact** | Among verified plans no longer than Recommended, choose the shortest that remains within a provisional five points of Recommended and passes the same technical and meaning checks. Break ties by editorial score. If nothing qualifies, retain Recommended. |
| **Detailed** | Compare all considered lengths at least as long as Recommended within the same quality band as Compact. Maximise a separate incremental value measure versus Recommended. Reward distinct worthwhile moments and improved legibility, subtract repeated views and crop loss. Keep Recommended without a positive gain. Prefer fewer pages on a tie. |
| **Custom** | Choose the highest-ranked validated composition with exactly the requested inside count. Keep every non-negotiable requirement. Show meaningful changes and existing warnings before applying. |

For Detailed, use a deterministic starting formula averaged equally across visits. `gain = 0.5 × additional distinct strong moments + 0.3 × legibility improvement − 0.1 × extra repetition − 0.1 × crop loss`. Scale each gain or cost to 0–1 against the Recommended composition, cap additional moments with diminishing returns and record why extra space helped. Measure improvement for already selected photos as well. Do not stop on a single flat step. The initial bands and weights are hypotheses to evaluate. Keep the mode order **Compact ≤ Recommended ≤ Detailed**. No forced separation. Persist the selected mode. A preset adapts to future book changes. A Custom request remains an explicit count until changed.

### 5.5 Explain impossible, uncertain and changed targets

A safe analytical floor is mandatory section pages plus at least one page per included visit. Strengthen it with forced page partitions and protected picks only when mathematically valid. The true minimum may be higher. A maximum must account for legal single images, actual spanning rules and every eligible selection. A reachable set can have gaps. Do not use binary search or assume every integer between endpoints works.

- On an exact match, show the validated proposal. On a miss, expand promising local alternatives before giving up. Search both sides of the target and preserve the current valid composition as an option. For a complete search offer the closest valid lower and higher counts when each exists. With partial search describe only **options found**.
- Distinguish `exact`, `proved_out_of_range`, `proved_gap`, `options_found`, `pending`, `blocked` and `stale` internally. A proven floor or exhaustive valid universe can justify an impossibility claim. A shortlist, timeout or heuristic cannot. Never silently convert a request to a different target.
- An invalid staged target leaves the saved book untouched. If an applied target becomes impossible after a correction, addition, new source or loss of access, keep the customer’s edit and the requested count. First attempt a same-count repair. If that fails, present a safe, complete proposed alternative with an explicit accept action. Keep unrelated exports and downloads accessible. Never continue showing newly forbidden imagery in a stale proof.
- If no valid complete proof exists, show the specific cause with the existing direct recovery. A book with no eligible photos cannot be filled by cover and map pages. Avoid a string of generic alerts.

### 5.6 Worked example with the walkthrough

Seed nine synthetic photos in the same four visits as the Bayside example. Preserve seven picks in visit counts **3, 1, 2, 1**. For this test, use printable geometry that permits the three-frame and two-frame collages, ordinary singles, no forced panoramas, no map and no closing page. Keep the cover on. This controlled fixture applies only to the specified geometry.

| Request | Inside | PDF | Expected composition |
|---|---:|---:|---|
| Most compact legal arrangement | 4 | 5 | Three-photo collage, single, two-photo collage, single. Four visits remain visible. |
| Custom 5 | 5 | 6 | One valid choice splits the two-photo visit onto two pages. All seven picks survive. |
| Custom 7 | 7 | 8 | Seven singles. The same visit IDs and order remain. |
| Custom 3 | — | — | Cannot cover four visits. Offer the verified four-page option. No change until accepted. |
| Custom 5 with cover off | 5 | 5 | Same inside target. Verify the first side and current frame link again. |
| Map with two directory pages, closing and cover on | 9 minimum | 10 minimum | Four visit pages + two map + two directory + one closing. This depends on the specified directory and geometry. |

A practical second example has 36 included visits, two map pages, two directory pages and a closing page. Even before allowing for any additional splits it needs at least **41 inside pages**. A request for 40 must never silently drop a visit or switch the map off.


## 6. Publication, editing and background work

### 6.1 One canonical result per draft

Use existing persistence and worker infrastructure. Introduce additive records only where missing. Use the current migration head. An active plan describes the composition of accepted picks. A proposal is temporary and cannot change committed reads. An export is an immutable copy of a committed revision.

| Record | Minimum contract |
|---|---|
| Settings intent | Project, policy version, mode, optional positive Custom inside count, formatting and existing layout preferences. Keep requested and achieved counts separate. Distinguish an unconverted book from a newly recommended book. |
| Input revision | Stable ordered fingerprint of project and scope, eligible source membership, effective place-day revisions, analysis and thumbnail versions, exclusions, local ordering, stack rules, pin/hero state, accepted set, placement intent, crops, notes, titles, cover, section flags, format, fonts, renderer and editorial policy. Include the prior plan where stability depends on it. |
| Composition | Project revision, plan ID, status, counts, recipe version, ordered picks and layout references, summary and scene hash. Reference protected intent without overwriting it. Use the current accepted rows as the source for gallery and book reads. Prevent cycles where applying the plan reschedules itself. |
| Proposed change | Opaque short-lived ID bound to project, actor, permissions, request identity, base revision, settings and fingerprint. Include expected preview, chosen count, protected-state digest, delta and warnings. Expire inaccessible or superseded proposals. |
| History | One operation ID links the before and after composition, setting changes and affected asset/visit decisions. Record actual differences. Preserve the project’s existing scoped Undo, deletion and retention rules. |

Use additive actions following current request-validation patterns. Suggested responsibilities follow.

- **Preview** accepts an authorised project revision and complete staged settings. Return a proposal or a resumable pending ID. No draft or photo mutations, ledger writes, history pollution, new curation requests or visible revision changes. Read-only collaborators cannot gain edit or export rights from a proposal.
- **Apply** accepts the proposal ID, expected revision, expected preview and idempotency key. Recheck rights, membership, policy, settings, actual counts and protected edits. Reject stale or tampered proposals. Never accept a client-provided recipe, inferred rank or substitute asset list as authoritative.
- **Undo** validates the applicable operation token and current rights. Restore the earlier composition as a new version. If someone edited the book in the meantime, preserve their work and reconcile only safe changes. Never restore deleted or revoked content.
- **Read and export** consume the published composition. For enabled books require the expected book revision, current plan and preview hash, cover and normal warning approvals. Retain old clients only where they can satisfy the current safety contract.

### 6.2 Publish once, atomically

1. Build immutable inputs and perform analysis outside locks. Recheck scope, versions, access and cancellation immediately before publishing. Coalesce duplicate requests and handle expired leases through the existing worker system.
2. Prepare the candidate revision for one guarded transaction or versioned atomic pointer switch. Validate every choice. Include decisions, recipes, settings, history, affected selection revisions and follow-up invalidations together. Touch the project once. Never show a half-shortened book. Keep old data readable for the required rollback window.
3. Preserve selection semantics. In the snapshot `savePicks` treats the literal source `automatic` specially. A new string such as `editorial` can accidentally convert automatic choices to reviewed ones. Refactor the domain writer to separate origin from protection mode. Preserve `selection_accepted`, `automatic_picks`, pins, full reviews, hero intent, stack overrides and priorities. A book length change must not silently rewrite every memory’s pick limit.
4. Before committing or switching the active pointer, reconstruct the staged selection and recipe. Compare frame identities, crops, text, warnings, sides and the canonical layout digest with the approved proposal. Exclude volatile revision fields from the layout digest. Abort on mismatch. Bind the final revision to the production preview hash. Commit once. Replaying the request returns the same result.
5. Register the changed plan with the existing read and invalidation paths. Reconcile All photos, library usage, selected versus printed status, Standouts, memory cards, notes, cover suggestions, Contents, search, sharing, warnings, page links, Reports and downloads. Suppress the editor’s own output as a cause for another identical task.

### 6.3 When to recompute

| Event | Scope and behaviour |
|---|---|
| New book | Start from a complete local composition as soon as possible. Use Recommended automatically for the first stable output. Keep genuine progress visible. A slow editor can fall back to the validated baseline without blocking a healthy book. |
| User swap, pin, crop, reorder or note | Apply the personal action first. Freeze unrelated automatic picks and repair that visit and relevant neighbouring layouts. Recheck the global length and coverage. Prefer stable pages. If another spread must change materially to preserve Custom, preview the impact. |
| New photos, detachment, v2.3 placement or context removal | Wait for the relevant coherent membership revision. Rebuild changed options and affected dependencies. Check facing-page changes downstream and rescore the complete book. Reuse unchanged option caches. Never reassign a place. |
| Size, length, section visibility, layout, framing or per-visit maximum | Stage a full replan through §2, preserving pins, complete reviews and protected manual layout. Do not invoke per-setting mutation paths during preview. |
| Late local curation, better metadata or new scoring policy | Invalidate only genuinely changed dependencies. Recheck any pending work. Never let a late local worker overwrite published global choices. Do not replace an already inspected proof merely because a score improved. |
| Title or print text | Revalidate text bounds and affected layout. No fresh model assessment or place lookup. A file-size-only change cannot change the composition. |
| Reopen, download or retry | Read the saved plan. No opportunistic re-edit, extra billing or re-assessment. Existing export jobs continue against their own frozen input subject to access policy. |

Use the existing outbox and ownership, lease, cancellation, progress and fairness mechanisms. A worker result records its input generation. A newer request remains pending after an older run exits. Cancel speculative previews before they can commit. While ordinary changes settle, show the last consistent authorised proof with accurate status. After revocation, immediately suppress disallowed content. If the owner starts editing or exporting a valid fallback, keep that version stable. No surprise second redesign.

### 6.4 Migration and rollout

Default newly enabled books to Recommended. Preserve existing v2/v2.3 drafts exactly on migration and first open, including automatic choices, pages, count, size and manual state. Represent their existing composition as **Current layout** when needed. Allow a reversible Recommended preview from Size & layout. A deliberate choice to change length activates the new plan. Opening a book, a background model change or an unrelated title correction cannot opt it in. Apply mandatory access and membership corrections under existing rules.

Keep unconverted v1 books on their existing path. Do not re-export, mass re-curate or change finished books. Introduce separate controls for shadow computation, automatic publication on new drafts and interactive length changes. Disable new writes safely on rollback. Retain readers for accepted v2.4 plans and their exact output. Reverse a defective change only where version checks allow it. Never resurrect older evidence, remove a later edit or re-enable legacy writers against new data.

## 7. Prove the design still feels like 7book

Use the bundled original HTML and the included v2.3 design contract. Check the reference digest in v2.3 §2.4. Keep the reference outside production. Never ship its demo accounts, scripted timers, local file cap, Reset, reduced-resolution output or simplified editor logic. Update the applicable repository guidance to capture the new tab-free length pattern, protected editorial choices and verification steps.

Before editing, walk the sample upload → ready proof → export path. Select the bicycle on page 2, open its photo and place, follow the other Brighton Beach visit, then go Back. Exercise swap, Undo, crop and size change. Capture the original settings view and the equivalent current application states. Record which prior tests and v2.3 references are in force.

| State | What to compare | Required difference or invariant |
|---|---|---|
| Landing, approval and first book | Reference V01, V02, V05 | Same horizontal header, compact type, paper and plum palette, strongest action, proof scale and navigation. No added question or editor dashboard. |
| Size & layout | V06 settings sheet | Same thumbnail, controls, spacing and actions. Add Book length beneath size. Show inside and PDF counts when they differ. Numeric field appears only on Custom. Keep the primary action reachable above the mobile safe area and keyboard. |
| Previewing a shorter book | V05–V06 current frame and proof | The relevant image stays in view. Clearly distinguish preview from saved state. No automatic page jump on every keystroke. |
| Infeasible or stale Custom count | V08–V09 receipt, warning and recovery patterns | One short explanation and real options beside the input. Keep a safe exit. No hidden switch or disabled button without a reason. |
| Applied, undone, then exported | V03–V07 and V10 | Same contextual tray, photo links, selected frame, Back and download pattern. Actual scene and customer-visible counts agree. |
| Later context change | v2.3 A08, V08–V10 | Existing changes flow, deliberate edits survive, Custom conflict shown only when consequential. Do not introduce a second Activity stream. |

Compare the reference, pre-change app and final implementation side by side at **1440 × 900** and **390 × 844**. Check **760/761** and **800/801** px boundaries, 768 × 1024, 1024 × 768, 1920 × 1080, representative Firefox and WebKit, keyboard-only, touch, reduced motion, zoom, 320 CSS px reflow, long labels, slow responses and loading with focus inside the sheet. Capture before, during and after interactions. Test one-tap cancellation, Escape, keyboard focus return and stale requests arriving out of order.

Record each comparison in the v2.3 evidence format with an actual screenshot, measurement, interaction trace, discrepancy, fix and retest. Apply the closest reference to new states. Correct unexplained drift. Existing CSS or a passing prior screenshot cannot justify it. No rebaselining to hide regressions. Follow the project’s independent review process.

## 8. Implementation backlog

Keep `docs/7book-v2.4-progress.md` separate. Record branch and migration head, current state, affected roles, contract, test evidence, failures, fixes, remaining gates and next action per ticket. If earlier releases are unfinished, prove existing behaviour, coordinate overlapping files and continue independent work. Do not restart them.

| Ticket | Dependency | Deliverable | Exit |
|---|---|---|---|
| **24-00 · Baseline** | Current branch | Inspect real code and prototype, capture screens and representative exports, audit alternative writers, pin semantics, layout rules and billing. Record the local-only comparison baseline. | E01, E04, E16 baseline. Failing assertions for confirmed gaps. |
| **24-01 · Inputs and intent** | 00 | Immutable plan inputs, permission boundary, protected choice types, version adapters, fingerprint and additive persistence. | E04, E05, E13. No changes to existing proofs on upgrade. |
| **24-02 · Layout alternatives** | 01 | Shared recipe enumerator, side-aware partitions and exact section count helper. Validate both facing sides and note handling with the current renderer. | E06–E08, E15. Reachable paths replay to the same geometry. |
| **24-03 · Whole-book selection** | 01–02 | Legal variant generation, global scoring, cover and boundary handling, deterministic tie-breaking and local reasons. | E02–E05. Independent local suggestions alone cannot pass the context tests. |
| **24-04 · Length solver** | 02–03 | Exact reachability over valid menus, bounded creative ranking, preset policies, fallback witnesses, justified bounds and strict final validation. | E06–E10 and E17. Compare tiny menus against exhaustive enumeration. |
| **24-05 · Publish and recover** | 01–04 | Worker integration, optimistic concurrency checks, batched writes, replayable plan, one Undo, invalidation and fallback. | E11–E15. No partial proof, stale commit, new charge or access leak. |
| **24-06 · Production journey** | 04–05 | Add the single Book length control. Complete preview, counts, conditional alternatives, return, impact, Apply, recovery and downloads. Update scoped project UX guidance. | E01, E09–E12, E16 and §7. Real browser evidence. |
| **24-07 · Evaluate and release** | All | Quality comparison, stress and migration rehearsal, production-path file checks, independent visual review, rollout and rollback evidence. | E01–E18 and §10. Mark unmet gates explicitly. |

**First end-to-end demonstration.** Build the four-visit example through the actual scene before tuning the weights. Show the five-page PDF, preview Custom 5 inside, cancel without writes, apply to get six PDF pages, Undo and verify the original file. Then prove the middle-visit example with a locked control. Keep all other tickets in scope.


## 9. Acceptance suite

### 9.1 Supplied length checks

The handoff ZIP contains `checks/length-cases.json` and `checks/check-length.mjs`. Run `node checks/check-length.mjs` from its extracted root. It exhaustively checks ten small synthetic menus and 22 target requests without reading any customer data. Each visit lists permissible page counts for left and right starts. A gap can deliberately be artificial. These tests isolate solver arithmetic. They do not establish that a real photo set can render those recipes.

Add a test adapter in the current checkout that feeds only the menu inputs to the real reachability code. Produce a JSON object keyed by case ID. Each value contains sorted unique arrays `inside` and `exported`, plus `targets` mapping each target string to its exact match or nearest available lower and higher options in order. Return empty arrays when no complete path exists. Never read expected answers in the implementation. Pass the adapter output path as the second argument, for example `node checks/check-length.mjs actual.json`. Confirm a deliberately incorrect result fails. Add an independent small-set test that enumerates actual scene recipes on both sides and compares exact lengths and strict renderability. Keep fixture code outside production.

### 9.2 Required cases

| ID | Exercise | Pass condition |
|---|---|---|
| E01 | New book, ordinary photos and no personal context | No extra decision or cost. Recommended creates a complete, exportable proof. A singleton works. Empty inputs explain the actual missing requirement. |
| E02 | Constant middle visit with changed neighbours, then changed distant repetition only | For the calibrated ties in §4.5 the winner changes for the intended reason. Locked control stays fixed. Reopening does not randomise choices. |
| E03 | Thirty similar restaurants with viable alternatives, a unique opening, strong last image and a repeat-only visit | Reduce avoidable repeated leads against the same local baseline. Include all thirty place-days. Retain the repeat-only visit and deliberate selections. No reordering or fabricated captions. |
| E04 | Partial pins, complete reviewed sets, hero, exclusions, crop, notes, cover, explicit order, edited stacks and maximum of seven | All protected intent survives shortening, expansion, reflow and Undo. Temporary gallery selection has no effect. Conflicting settings are explained without mutating intent. |
| E05 | Tagged, partially tagged, untagged and disallowed data. Missing embeddings, model changes, colour stats absent, same image in two projects | Use only compatible permitted inputs. No fabricated identity, sentiment or colour. No automatic paid call. Cover audience stays independent. No cross-project feedback. |
| E06 | All ten supplied menus, exhaustive tiny real recipes, gaps, failed witness, beam pruning, invalid counts and timeouts | Exact menu counts and target neighbours agree. No false bounds. At least one valid witness survives for each advertised count. A timeout reports only what is known. |
| E07 | Four-visit worked example with cover on and off, split a pair, one per page and a protected three-frame page | Counts match §5.6 under the stated constraints. Validate each proposed asset and frame. Never split or merge two memories to reach the count. |
| E08 | Map off, map on, extra directory pair, closing, no cover, odd lengths, left panorama and right-start companion | Derive numbers and sides from the actual renderer. No filler, split seam, lost caption or directory substitution for coverage. PDF and page archive agree. |
| E09 | Compact, Recommended, Detailed, Custom, equal options and a very sparse collection | Preset order holds. No forced separation or low-value padding. Custom applies exactly or offers verified alternatives. A lower and higher gap remains visible. |
| E10 | Change size, framing, per-visit maximum, sections and length rapidly, then cancel or apply twice | No mutation on preview or Cancel. Older replies cannot win. One idempotent commit and one exact Undo. Counts and focused occurrence survive reload. |
| E11 | Swap a secondary collage frame, crop it, navigate to the place, return and shorten the book | Swap is confined to the same visit. The intentional replacement stays. Back returns to the correct frame or a precise recovery. Unaffected visits do not churn. |
| E12 | v2.3 late place assignment, source revocation, new upload and manual correction while a Custom preview is open | Newer edits prevail. A changed required count is explained, never silently applied. Old private facts cannot reappear. Reconcile all eligible visits. |
| E13 | Two tabs, viewer, invited editor, owner, expired access, stale job, old proposal, duplicate requests and deleted photos | Server denies unauthorised actions. No private leakage in explanations, diagnostics or files. Retry is safe. No lost edit, double charge or stale write. |
| E14 | Active and archived older drafts, interrupted worker, stale local vote, policy change, fallback, rollout and rollback | No forced redesign. No retry loop. Existing proofs and old downloads remain intact. A background job cannot silently undo an edit. |
| E15 | Every format in the active catalogue, legacy 10 × 8 included, Fill and Fit, one to seven picks, extreme ratios and print warnings | Verify actual files, bounds, focal crops, protected text, PPI, sides, composition, PDF size and image dimensions. No stale export. Older frozen bytes remain identical. |
| E16 | Untouched journey, settings and all new failure states under §7 | Real browser captures, interaction traces and independent comparison. The prototype remains recognisable. No compulsory editorial step, inaccessible control, new dashboard or unexplained drift. |
| E17 | Many visits, thousands of assets, large bursts, weak network, interrupted requests, concurrent projects | No per-target assessment or full-library all-pairs work. Bounded time and memory, correct recovery, fair scheduling and working safe fallback. Record actual measurements. |
| E18 | Blind comparison with the prior book at comparable length, automatic and manual correction paths | Report preference, mistakes, avoidable repetition, coverage, effort, edits and cost under §10. No unsupported quality claim. Mark unrun human trials pending. |

### 9.3 File and integration verification

Run the checkout’s actual typecheck, tests, build, migration, worker and browser checks. The snapshot uses `npm run typecheck`, `npm test` and `npm run build`. Its unit script does not run every evaluation. Extend the current equivalents of `packages/selection/index.test.ts`, `packages/book/layout.test.ts`, `evals/curation.ts`, `evals/pick-tuning.ts`, `evals/book-workspace.ts`, `evals/photobook-formats.ts`, `evals/photobook-render.ts` and `evals/workflow-recovery.ts`. Keep v2.2 T17–T19 and v2.3 A08, A10, A11, V01–V10 plus all affected regressions.

Use isolated authorised inputs and the real project, worker, layout and renderer paths. Download and inspect the PDF and page archive. Verify page order, page count, MediaBox dimensions, expected raster scale, frame identity, text, crop bounds, binding and panorama seam. Compare page content using geometry and appropriate visual tolerances. PDF compression and full-quality JPEG output may differ in bytes. Compare a previously frozen file against its own saved checksum after subsequent changes. No silent re-render of the original. Verify that exports with pending or stale proposals cannot substitute that proposal for the displayed saved proof.

## 10. How to decide whether it improved the book

**Baseline.** Freeze the prior local-selector result on the same authorised inputs, protected edits, format and sections. Keep the reference result unmodified. Compare the full Recommended result with that baseline for the product question. Run a second matched-length comparison to isolate editorial judgement from the effect of buying more pages. Record when matching the exact baseline length is infeasible. Never count a larger book as an automatic win.

**Evaluation set.** Use separate development and held-out collections grouped by owner or outing. Include the restaurant example, multi-year repeat places, family scenes, architecture, landscape, night, high motion, street details, sparse and dense visits, deliberate repeated poses, conflicting crops and a book with no people metadata. Vary size and preserved manual state. Keep personally identifiable fixtures out of source control.

**Proposed pilot targets.** Set these before the held-out evaluation. Record denominators, ties, owner-level uncertainty and failure modes. These are proposed targets to verify.

| Measure | Gate or target |
|---|---|
| Correctness and trust | 100% included visit coverage in valid proofs. Zero lost protected choices, unintended place changes, false exact counts, unauthorised disclosures, stale exports or duplicate charges. |
| Repetition | At least 25% fewer avoidable repeated dominant compositions on labelled repetitive collections versus local-only. Count an adjacent repeat as avoidable only if an authorised, printable alternative of comparable quality exists. Exclude deliberate repeats. Examine missed meaningful repeats separately. |
| Preference | Start with at least 30 independent paired book judgements using representative consenting owners, randomised order and an explicit tie option. Aim for at least 60% preferring the editor at comparable length. Report ties within the denominator, confidence intervals and cohort results. Expand evidence if uncertain before broad release. |
| Personalisation | Track undo, swap, restoration of removed photos, rare-person omissions where labelled and voluntary length changes. Investigate systematically worse groups. Never optimise toward fewer corrections by hiding controls. |
| Effort | No added required action on the ordinary route. Reuse the v2.2 active-time method including reading, hesitation, corrections and opening the download. Retain the under-ten-minute goal and report waiting separately. |
| Performance and cost | No additional photo assessment or proposal charge. Proposed warm-preview p95 within two seconds for a cached 100-visit book on documented test hardware. Benchmark cold start and 1,000 visits separately. Measure peak memory, queue time and concurrency. Keep large jobs cancellable and non-blocking. |

For each result record fixture version, policy, conditions, comparison method, anomalies and actions. Use coarse, permitted aggregate telemetry. Exclude personal names, embeddings, images, captions, coordinates, source contents and private rationale. Do not infer customer satisfaction from automated tests. Human preference, accessibility review and production timing remain pending until actually measured.

**Release sequence.** Run read-only comparison first. Verify the full acceptance matrix on isolated data. Rehearse rollback. Enable new drafts for an authorised internal group, then a small owner cohort when approved. Keep existing books stable. Investigate regressions before widening. Do not deploy, launch customer research, incur costs or alter live accounts without separate authority.

**Definition of done.** A new owner gets a thoughtful proof automatically. An owner with a page target can see the exact effect, accept it once and undo it. Every included visit and deliberate choice survives. Export reproduces the approved composition. The implementation report maps every ticket, E01–E18 and applicable prior regression to code, commands, captures, file evidence and an honest pass, fail or blocked status.

