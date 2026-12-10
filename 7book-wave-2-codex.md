# 7book — Wave 2: the free beta

**Implementation brief for Codex** · 10 December 2026

## 1. Product direction

7book turns a camera roll into a beautifully designed photo book. Each memory is one two-page spread with no more than seven distinct, Instagram-worthy photographs. The user edits memories, not layouts. Wave 2 turns the working foundation into a polished, usable beta: easy photo ingestion, observable background processing, transparent editorial selection, personal storytelling, an image-led cover, and a distinctive chunky visual identity.

Treat this as an additive specification, not permission to replace the existing architecture. The owner's report confirms enrollment, sign-in and private project creation, a schema-valid Qwen assessment (224 seconds on CPU), HEIC decoding, offline SigLIP2 embeddings on Windows/Linux amd64, and a 10-page PDF proof with 10 × 8-inch pages and embedded fonts. These are reported results, not independently reproduced here. The repository source was not accessible in this session; inspect the actual checkout before choosing implementation details. Preserve existing data, authentication, proof tests, Docker/Make/PowerShell workflows and migration history. macOS/arm64, actual print review, and upload/editing journeys remain open.

### Non-negotiable rules

- Each included memory occupies exactly two facing landscape pages, with one to seven photos, at most one from each confirmed similarity stack.
- Metadata clustering and visual micro-clustering remain separate. Missing/ambiguous capture time or location still requires user resolution. Never invent facts to make grouping easier.
- Store image analysis and embeddings against reusable private assets. Reusing an asset must not automatically trigger expensive inference. Existing assessments remain available; new rubric versions are explicit migrations or user-triggered upgrades.
- User choices, including titles, descriptions, pinned photos, cover override and stack corrections, outrank AI suggestions. Never silently overwrite them.
- Single branded style, one physical page size, memory-based editor, optional map, high-resolution PDF and individual page exports.
- Free beta, not a simulated subscription product. No fake payment flows, social metrics, demo analytics or placeholder buttons.

## 2. Definition of the beta journey

1. Sign in / enroll using existing authentik configuration.
2. Open a dashboard with real books, cover thumbnails and processing status. Create a book with title and timezone (searchable IANA dropdown).
3. Land on the project's Photos view, with an unmistakable **Add photos** action. Drop files, select multiple files or a folder where supported, or reuse account assets.
4. Uploads begin; completed transfers enter durable processing immediately. Navigate freely to Memories or Book while uploads/analysis run. Returning to the project or signing in again recovers server state.
5. Review suggested memories and a clear exceptions inbox. Resolve ungrouped photographs without fabricating timestamps or coordinates.
6. Open a memory as a tactile, photo-led workspace. Review the AI's Instagram-worthy picks, compare stacks, see scores and reasons, pin meaningful images, reorder and replace.
7. Ask AI to draft a title and description. Optionally talk about the memory in a short guided conversation; review the resulting first-person draft and explicitly apply it.
8. See the book update, including a suggested cover hero chosen from the selected photos. Toggle the map, review preflight, export.

## 3. Implementation audit and priorities

Start by inventorying actual routes, schema, upload service, workers, queue configuration, analysis schema, selection engine, fonts, layout engine and PDF tests. Record each requirement as existing / incomplete / new. Identify what the current date/title overlap actually comes from. Do not assume filenames or framework choices from the first brief if the checkout differs. Add migrations, not destructive resets. Use the existing worker system where possible.

Priority P0: photo entry point, upload and durable processing, timezone dropdown, layout bug, existing authentication regression tests. P1: score rubric, stack-aware selection, review UI, cover, story generation. P2: complete design system, motion, responsive polish, export verification, platform and beta hardening. Establish design tokens and a real visual proof early so P0/P1 screens are built in the final visual language rather than requiring wholesale redesign later.

## 4. Art direction — cute, chunky, editorial

The supplied first output demonstrates the right starting point: warm cream paper, coral/yellow/lavender/mint spreads, restrained photographs and a dark title page. It also shows tiny date/location/description labels, excessive unused space in some compositions, and a date visibly overlapping the title. Preserve the warmth and photographic restraint while fixing hierarchy and density. The second reference is a mood board of extra-heavy block lettering, soft groovy letterforms, imperfect handmade shapes, saturated two-tone colour pairs and expressive stacked typography. Use it as inspiration, not a source of licensed font files or copied logos.

Design concept: **a little book of big feelings**. Think a modern independent stationery brand crossed with a reliable photo-organizing product. The web interface should feel finished and intentionally playful; the book should look designed rather than templated. Chunky does not mean childish, illegible or randomly decorated.

### Research references and implementation choices

Use these primary references to validate type licensing and visual direction during implementation. They are reference destinations, not a claim that the linked pages were independently retrieved in this session.

- [Titan One](https://fonts.google.com/specimen/Titan+One) — proposed default display type: heavy rounded silhouettes, strong short headlines. Confirm glyph coverage, especially accented place names. If the uppercase/lowercase proportions or print proofs disappoint, evaluate [Lilita One](https://fonts.google.com/specimen/Lilita+One) and [Bowlby One SC](https://fonts.google.com/specimen/Bowlby+One+SC) as alternatives; choose ONE final display face, not a user-facing selector.
- [DM Sans](https://fonts.google.com/specimen/DM+Sans) — proposed UI/body type, readable labels and long descriptions. [Google Fonts licensing FAQ](https://developers.google.com/fonts/faq) and each font's own license: vendor exact licensed files and notices, no runtime CDN dependence; embed fonts in PDF.
- [Material Design 3 motion](https://m3.material.io/styles/motion/overview) — purposeful shared-element movement, not decoration for its own sake.
- [WCAG 2.2](https://www.w3.org/TR/WCAG22/) — contrast, keyboard operation, visible focus, reflow, reduced-motion handling. Normal text 4.5:1, large text 3:1; validate actual pairs with automated tests.

### Design tokens (proposed starting values)

| Token | Hex | Role |
|---|---|---|
| paper | #FFF8EE | warm canvas, print base |
| ink | #272238 | dark plum text / cover contrast |
| coral | #FF795F | energetic accent |
| orange | #BA380A | dark orange foreground on pale aqua, subject to contrast checks |
| butter | #F7D66B | cheerful accent panel |
| mint | #B8DDC9 | calm accent panel |
| lilac | #B7B0ED | playful accent panel |
| aqua | #A9E0E6 | bright secondary accent |
| border | #E1D8CC | quiet separation |

Use dark ink on pastel fields; cream on ink; test all interactive states. Do not place small white text on coral or yellow. Use coral/aqua and butter/lilac primarily as two-tone decorative pairs, with ink for text where needed. Large bold typography, occasional offset hard shadows, pill tags, 12–20px corners, 8px spacing grid. Avoid glassmorphism, generic gradients, excess shadows, tiny text and rainbow colouring every control. One accent per memory, assigned deterministically from stable memory ID and not changed by reorder. Color is not the sole status indicator.

Typography for web: display 36–52px dashboard, 28–40px project/memory titles, 22–28px section headings; DM Sans 14–16px normal text, 12–13px metadata minimum where practical. Tight but non-overlapping display leading, body leading ~1.5. Use display face for titles and wordmark only, not utility labels. Allow responsive sizing, wrapping and fallback glyph metrics. Wordmark: custom typeset lowercase `7book`, chunky, one or two approved colors; no copied third-party mark.

### Shell and screens

- Desktop shell: ~230px left rail (wordmark + small Free beta tag, My books, project navigation, account/help); sticky project header with title, status, Add photos and Preview/Export actions. Content fills available width with bounded readable panels, not a lone small centered form. Avoid adding empty filler merely to occupy space.
- Dashboard: project grid with substantial cover thumbnails, memory/photo counts, genuine readiness states, clear create button and functional empty state. Show recent activity only if actual data exists. Free beta badge and feedback affordance; if feedback has no configured endpoint, show a transparent local issue-report option rather than a dead button.
- Project: Photos / Memories / Book navigation with counts; active work status visible across views; concise onboarding checklist for new books. On mobile use top tabs and stacked panels, not a permanently expanded sidebar.
- Photos: drop zone when empty, compact toolbar thereafter; grid/list with filters (all, processing, needs memory, ready, failed), thumbnails with progress ring, stack badges where applicable, multi-select and retry actions. No fake sample content in real projects.
- Memories: card grid or chronological timeline with large cover thumbnail, chunky title, date/location, selected count (e.g. 5/7), pending status; exceptions clearly accessible. On open, transform the clicked photo/card into a hero-led detail view. Editor includes photo strip, story section, score/alternatives drawer, and sticky save/return actions; no book canvas editing.
- Book: realistic spreads, page navigation, map toggle, cover settings, preflight and export. Click spread to edit memory and return to same scroll/page. Book preview should be big enough to judge composition; offer zoom/fullscreen without allowing drag-layout editing.

### Motion and tactile interactions

Use existing motion library or CSS; add a small dependency only if required. Target 160–240ms routine transitions and 300–450ms shared-element memory opening. On card click, expand selected image into the memory hero, animate surrounding cards out softly, then reveal title and editing controls; on back reverse toward the original card when feasible, preserve focus/scroll. On pin/replace use small card lift and snap, not constant wobble. Progress ring transitions smoothly on actual state updates; static indicator if reduced motion. Keep keyboard and screen-reader navigation, focus management, Escape/back, and direct URL entry functional. Honor prefers-reduced-motion with fade or immediate swap; no blocking animation or sound. Avoid animating layout on hundreds of thumbnails. Never delay editing for a decorative entrance.

## 5. Timezone dropdown and metadata

Replace free-text default timezone with a searchable combobox of canonical IANA names (e.g. Australia/Melbourne). Display friendly label, region and optional current UTC offset; offset alone is not a timezone. Browser detected timezone is a suggested default, not an irreversible assumption. Validate server side using the runtime's timezone database; persist IANA ID, retain original EXIF timestamp/offset separately. Existing invalid values need a migration/review path, not silent reinterpretation. When timezone changes, only recompute interpretations for photos whose capture time lacked an explicit offset; preview affected grouping and preserve confirmed assignments. Test DST transitions, ambiguous/nonexistent local times, explicit offsets, missing metadata, non-English city search and keyboard selection. Project timezone is not proof of a photo's location.

## 6. Uploads and background processing

The Add photos action must be obvious from project creation, empty Photos/Memories views and the persistent project header. Provide file picker, drag/drop, folder selection when browser supports it, and reuse existing assets. Support existing accepted file types and HEIC; report unsupported/corrupt files per file. Use current resumable upload architecture if implemented; otherwise implement resumable transfers with authenticated ownership, byte limits, quota controls and server-side content validation. Show byte transfer progress separately from analysis. Allow cancellation, retry and removal. No API endpoint should wait for an LLM response.

Durable pipeline: original committed and SHA-256 resolved → extract metadata + generate thumbnail → independent technical/vision/embedding tasks → stack/selection suggestions for affected memory. Metadata clustering can run before vision finishes. Queue work after durable DB transaction/outbox; idempotent worker tasks keyed by asset and stage/version; reconcile queued work after restart. Separate queue concurrency for expensive vision vs lightweight metadata/thumbnail/embedding; default vision concurrency 1 on CPU. Make timeouts configurable with measured CPU latency in mind (reported 224s for one assessment); heartbeat/lease renewal, bounded retry with backoff, terminal failure and explicit retry, no infinite loops. Redis outage must not lose required work. Graceful worker shutdown and restart; stale lease recovery. Deduplicate across simultaneous projects for the same authorized asset. Never dedup across users in a way that leaks asset existence or access.

Expose project summary counts and per-asset stage state. Consider SSE with reconnect and polling fallback; use whatever existing API/event infrastructure fits. Server state is authoritative. Closing browser does not stop processing uploaded files; unsent bytes may require reopening and selecting files again. Keep UI responsive under 500+ photos via pagination/virtualization and batched updates. Never send originals or EXIF to third-party services by default.

### Thumbnail progress design

Show a circular progress ring around each processing thumbnail (or rounded rectangle outline if matching card geometry), numeric percent in a small pill, and stage label on hover/focus or expanded card. Transfer uses measured bytes. After upload, use a deterministic stage-completion percentage, e.g. metadata 15%, thumbnail/technical checks 15%, embedding 25%, vision assessment 45%. These are proposed weights, not elapsed-time estimates. Parallel stages count once when durable results commit. Label as processing steps, never imply 90% of model runtime has elapsed. While a long stage is active, show `Judging photo…` and indeterminate motion within the incomplete ring; no fabricated increments. Cached results may jump to complete; failure retains completed stage count and shows Retry; 100% only after all required asset outputs are durable. Memory-level selection readiness is separate. Expose accessible progress values and status without flooding live regions.

## 7. Instagram worthiness: a new editorial objective

Replace generic image quality with **Instagram worthiness**, defined as how compelling a photograph would be in a carefully curated, personal visual story — not an estimate of likes, popularity, attractiveness of people or social status. No Instagram integration, accounts or scraping required. Photos can be imperfect yet memorable. Preserve technical quality and print suitability as separate facts. Score the image itself, not a person's body, identity, age, wealth, ethnicity or inferred relationships. Do not penalize candidness, disability, nonconventional beauty or low-light scenes merely for their content.

Suggested v2 rubric (0–10 anchored dimensions, weighted to 0–100 overall):

| Dimension | Weight | What to assess |
|---|---:|---|
| Visual impact | 25% | instantly engaging, striking subject or visual idea |
| Composition & framing | 20% | intentional framing, balance, useful negative space |
| Light & colour | 15% | evocative lighting, coherent colour, mood; night scenes allowed |
| Moment & storytelling | 20% | expressive candid, meaningful detail, sense of place/action |
| Technical execution | 10% | useful sharpness/exposure; intentional effects acceptable |
| Editorial distinctiveness | 10% | memorable visual perspective rather than generic filler |

Each dimension uses an integer 0–10; anchors 0 unusable for this criterion, 3 weak, 5 ordinary, 7 strong, 9 exceptional, 10 rare. Server computes weighted score, rounds to integer and validates range. Don't ask model to make up a second conflicting total. `instagram_worthiness_v2` schema includes dimension scores, one short positive explanation, one concrete limitation if applicable, scene/shot tags, uncertainty (low/medium/high), visible technical flags, model/prompt/preprocessing versions. Treat model output as untrusted JSON; strict schema validation, capped fields, retries/repair within configured budget. Store raw result separately if needed, never display chain-of-thought. Make captions and factual metadata distinct from subjective visual judgments. Keep explicit print PPI check independent of score.

Suggested UI treatment: **The 7book score** with subtitle Instagram worthiness, chunky number `87/100`, small coloured pill, and a fun label such as `Standout` (85–100), `Book-worthy` (70–84), `Good contender` (55–69), `An alternative` (0–54). These bands are tentative calibration thresholds, not hard exclusions. No shaming language. Tap/hover opens breakdown bars, rationale and uncertainty; show whether AI picked it, user pinned it or it is a similar alternate. Scores should be visible on review thumbnails without requiring seven clicks. When pending, say `Not rated yet`; legacy scores labelled `Previous quality rubric` rather than falsely converting them. Provide sort by score and alternate order/time. User can choose any valid photo despite score. Allow optional selection feedback (kept/replaced and reason) locally; do not train automatically or transmit telemetry.

### Cache and evaluation

Add versioned rubric alongside old assessments. Use pinned model and prompt versions; store assessment references per selection where needed. Never rerun previously completed assets simply because Wave 2 installed. Offer explicit `Rate with new 7book score` action for legacy photos, preferably deduplicated across the account; explain cost/time. New photos use v2 by default. Don't compare incompatible scores as if calibrated; show incomplete ranking or documented provisional behavior until v2 candidates ready. Benchmark on a curated, consented local sample spanning portrait/landscape, low light, scenery, food, candid, burst, intentional blur and visually ordinary but meaningful images. Evaluate pairwise human preference, top-seven satisfaction, repeat stability and score distribution, not invented accuracy. Record model latency and queue throughput on owner's CPU; investigate optional GPU only with platform-specific proof. Do not silently swap model or image preprocessing.

## 8. Stack-aware selection and cover

Maintain two distinct clustering levels: memory grouping by metadata and shot stacks by image similarity plus available time/structural evidence. Reuse stored SigLIP2 embeddings; never compare mixed embedding spaces. Preserve manual stack merges/splits. Avoid single-link chaining; verify representatives or pairwise consistency. Do not merge distinct shots solely because both depict the same place/person.

Selection algorithm: eligible photos = decodable, assigned, not excluded. Apply pinned selections first; if pins conflict in a stack or exceed seven, request explicit resolution rather than breaking a hard rule. Choose best representatives for remaining stacks using v2 score plus novelty relative to chosen photographs (e.g. initial 75% editorial score, 20% diversity, 5% story coverage, all normalized; validate). Deterministic ties by stable ID/capture time. Select up to seven; if fewer distinct stacks exist select fewer. Avoid inventing a universal minimum score; show low-score choices as replaceable. Preview provisional picks while inference runs; never overwrite accepted/user-edited selections. Offer `Review new suggestions` with side-by-side diff and explicit apply. Keep hero/order overrides. Store selected photo IDs, ordering, pins, stack/rubric revision, suggestion version, user acceptance and rationale. Recompute only affected memories.

### Front cover highlight

Candidate set = selected photos in included memories only (not excluded alternatives or unrelated project photos). Default winner = maximum compatible Instagram-worthiness score across candidates, deterministic tie-break on cover crop suitability then stable order. This implements the user's highest-scoring requirement; crop fitness should not silently defeat a strictly higher score. If winner is unsuitable for the cover aspect ratio, use a contained composition or warn and offer alternatives. If no rated candidates yet show provisional cover from first valid selected hero, labelled provisional. Once cover is explicitly accepted/overridden, later results are suggestions, not automatic changes. If chosen photo is removed, invalidate override visibly and propose replacement. Offer `Use suggested cover` and `Choose another selected photo`, with focal point control but no layout editor.

Design one branded cover composition family: strong chunky title on a two-tone field, substantial highlight photograph with a clean crop or framed placement, small 7book wordmark, optional date range only if known. Use actual print-resolution image. Keep a title-only fallback when empty. Integrate cover into existing PDF structure without changing memory parity: if current export page 1 is title/front art, update that page; do not add a physical cover wrap/spine or duplicate title page without explicit printer specification. Inspect existing page model first. Dashboard thumbnails must use the same cover layout spec. Export frozen cover choice and crop with snapshot.

## 9. Personal memory storytelling (on demand)

Add `Write with AI` / `Regenerate` in the memory story section. Never auto-generate descriptions for every upload by default. Inputs: current selected photos (up to seven), existing visual assessments/captions, trusted capture time and confirmed location, user-provided project title/context, existing story if revising, and user-provided memory context. Prefer cached observations to avoid rerunning the vision assessment; if direct image input is necessary for the writing task, use bounded derivatives and clearly distinguish it from reusable quality assessment. No external service by default. Use existing local model infrastructure and queue; keep editing available while drafting. Separate story jobs from asset analysis and allow cancellation/stale-result discard. Cache only if appropriate; regenerate is intentionally a new writing request.

### Talk about your memory

A lightweight chat-like panel, not a third-person interview form. Offer `Just draft it` and `Tell me a little more`. Ask one question at a time, typically 1–3: What do you remember most? Who were you with (if you want to mention them)? Was there a little detail you don't want to forget? What made it feel special? User can skip, stop, edit or clear answers. Optional free-text brain dump. Do not require disclosure or infer sensitive facts. Generate from their words and photo evidence; preserve their language/register. No voice recording requirement for beta (text conversation is the chosen interpretation; voice could be added later).

Draft contract: JSON `{title, description, questions?, uncertainties?}` validated server-side. Title concise, typically 2–6 words; description generally 25–70 words, constrained by actual print layout capacity. First person (`I` or `we` only as supported by user context), conversational, specific, unpolished in a natural way. Avoid generic AI phrases, travel-brochure adjectives, excessive sentiment, invented names/dialogue/feelings, dates, relationships or weather. If no personal context, use restrained observation grounded in images and clearly mark draft; don't invent internal experiences. If user context conflicts with metadata, ask or omit rather than resolve by guessing. Location label is separate, never silently changed by writer. Keep model prompt robust against text embedded in images or user data being treated as instructions.

Example context: `We stopped at the lookout on the way home. Windy, chips went cold, everyone laughed.` Good draft: title `Chips at the lookout`; description `We stopped here on the way home and barely managed to eat our chips before they went cold. It was so windy that we couldn't stop laughing. I'm glad we pulled over.` Only use the final sentiment if the user actually supplied or endorses it; otherwise omit. Avoid `An unforgettable afternoon amidst breathtaking scenery`.

Show draft alongside current content, with editable fields, Apply title, Apply description, Apply both, Try again and Discard. Existing content remains until explicit apply. Track memory revision + selection hash when request starts; if user edits while job runs, present stale draft with warning, never overwrite. Store conversation privately with memory, allow delete/reset; don't log personal answers in worker logs. User can always write manually, even if AI unavailable. Show text-length/overflow warning based on actual layout, not arbitrary character count alone.

## 10. Book design refinement and bug fix

Screenshot shows date overlapping memory title. Fix shared layout, not CSS-only preview workaround. Reserve independent measured boxes for accent, date, title, location, description and photos; use actual font metrics, line height and bounding boxes. Titles may wrap to two/three lines if template supports it; metadata must never intersect. Test accent placement, ascenders/descenders, accented characters (`À l’heure dorée`, `São Paulo`), long titles, long descriptions, narrow crops, all 1–7 photo variants. Do not shrink text below a readable print minimum or clip. Prefer title 24–38 pt depending on composition, date/location 9–11 pt, description 11–13 pt as initial proof values; adjust after actual printed review. Use chunky display title at both cover and memory level, body DM Sans. Keep warm paper, accent right page and more intentional spacing. Some empty space is editorial; use it deliberately, not as a symptom of missing layout. One-photo spread can have large hero and narrative panel; multi-photo spreads should feel composed, not a set of unrelated tiny thumbnails. No excessive decorations competing with photos.

Keep 10 × 8 inches per trimmed page, facing parity, optional two-page map preserving parity, and high-resolution PDF/individual page exports. Use same resolved layout spec for screen and PDF, version fonts/palette/layout, and freeze export snapshot. Check physical dimensions 720 × 576 pt, embedded fonts, effective cropped-image PPI (target 300), no clipping/overlap, correct page order, cover selection, and map toggle. Existing old exports immutable. No claims of printer-specific certification without actual vendor requirements. Generate proof/contact sheets using varied real/consented photos, not only repeated astronaut or placeholder scenery. Include one, two, three, four, five, six, seven-photo memories and portrait/landscape/panorama combinations. Print a representative proof when owner can review.

## 11. Proposed data/API changes (adapt to actual code)

Additive schema concepts: `asset_assessment` versioned rubric/dimensions/score/rationale/status; `asset_stage` durable status/attempt/progress/error/version; `memory_selection_revision` source/pins/ordered assets/rubric/stack revision; `project_cover` asset/mode/focal/revision; `memory_story_context` private answers and retention; `memory_story_draft` job/input revision/output/status/applied revision; project timezone canonical ID. Reuse existing tables where equivalent. Constraints enforce ownership and idempotency; validate selected assets belong to memory, stack uniqueness, maximum seven, cover belongs to included selected set. Use transactional optimistic concurrency or equivalent revision checks. Never expose asset URLs without authorization. Keep raw model response bounded and protected. Provide migrations with rollback/backup instructions and compatibility with legacy data.

Logical operations (names illustrative): upload-init/resume/complete; list assets with stages and assessment summary; get project processing summary/event stream; retry asset stage; request v2 assessment; update timezone with affected-items preview; propose/accept selection; edit stack and pins; get/choose/reset cover; create story draft/regenerate/cancel/apply; export snapshot. All mutation endpoints validate auth, project/asset ownership, payload and expected revision. Use existing route patterns, CSRF/session protections and request limits. Return stable error codes and friendly UI messages. Avoid logging image bytes, tokens or personal conversations.

## 12. Implementation sequence and acceptance gates

| Milestone | Work | Gate |
|---|---|---|
| W2.0 Audit/design proof | inventory checkout, reproduce overlap, establish type/palette/tokens, benchmark pipeline | documented gap map and real cover/spread + app screen proof |
| W2.1 Ingestion | timezone picker, upload entry, resumability, durable worker, progress | new book → upload → navigate → reopen → see jobs complete |
| W2.2 Editorial intelligence | v2 rubric/cache, score UI, stack-aware picks, feedback | scored distinct picks; manual decisions preserved; legacy inference not repeated |
| W2.3 Personal stories & cover | on-demand queue, context dialogue, draft apply, cover hero | user can regenerate without overwriting; highest selected score is suggested cover |
| W2.4 Beta polish | shell, dashboard, project/memory workspace, transitions, responsiveness, accessibility | complete end-to-end journey with no dead controls or misleading states |
| W2.5 Print/release | typography collision fixes, real proof, PDF/page exports, backup/restart/platform checks | regression tests + proof + reproducible setup and known limitations |

### Required tests

- New account and private project still work; another user cannot read assets, score, story or export.
- Timezone dropdown keyboard search, valid IANA persistence, DST and offset handling; confirmed grouping survives change.
- Upload 100+ mixed photos, interrupted transfer, duplicate upload, corrupt file, HEIC, restart worker and Redis, browser close/reopen, cached asset reuse. Benchmark 500+ thumbnail UI with fixture data.
- Stage percentage advances only on committed results, failed stage never 100%, cache hit correct, out-of-order events cannot regress state incorrectly.
- Rubric JSON invalid/out-of-range recovery, deterministic weighted score, uncertainty display, legacy score label, v2 upgrade explicit, no duplicate inference on concurrent attachment.
- Burst stacks, distinct but semantically similar scenes, manual merge/split, fewer than seven stacks, more than seven stacks, pin conflict, missing metadata exception; selected set never exceeds limits.
- Highest v2 selected photo proposed for cover; unselected higher score excluded; manual override survives analysis; removed cover detected; preview/export same crop.
- Story generation with and without personal context; no invented details in curated test cases; cancel/retry; stale draft; user apply title only; offline/error manual editing still works.
- App empty/loading/error/ready states; keyboard navigation, focus return, mobile widths, contrast, reduced motion, no overflow; memory opening/back preserves position.
- PDF tests for all counts/orientations, long/accented text, date/title bounding boxes, embedded font, exact page geometry, map parity, high-resolution source pixels, individual page parity and immutable old export.
- Windows existing startup and backup/restore; macOS/arm64 verification if hardware available, otherwise clearly mark untested. No fabricated test passes.

## 13. Codex handoff instruction

Implement this brief in the existing 7book repository. Begin by reading the repository and current docs, running the existing tests, inspecting migrations, and reproducing the current PDF proof. Write a concise gap/implementation checklist in `docs/wave-2.md`. Keep the current self-hosted architecture and authentication unless an evidenced blocker requires change. Use incremental migrations and commits; do not delete user data or reset identity. Deliver real end-to-end behavior, not mockups. Build a cohesive design system with chunky two-tone styling, test it on real project screens, and include representative screenshot/proof artifacts. Run the production build, typecheck, unit/integration/E2E tests and print validation. Document exact setup commands, model versions and runtime limitations. Record test evidence, remaining blockers and platform coverage; do not claim a capability merely because a UI exists. Make all user-facing actions functional, including failures and empty states. If a requirement conflicts with the current implementation, preserve the product invariants and document the chosen adaptation.

**Definition of done:** a user can create a book, immediately find how to upload, watch truthful background progress, resolve exceptions, review distinct Instagram-worthy photographs with understandable scores, tell their story in their own voice, see a beautiful chunky-style book with a photo-led cover, and export the same high-resolution pages they previewed — without ever needing to design a page themselves.
