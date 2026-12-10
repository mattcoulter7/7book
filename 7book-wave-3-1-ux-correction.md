# 7book — Wave 3.1: Interaction quality and visual correction

**Codex implementation brief · Mandatory UX remediation before Wave 4**

## 0. Why this wave exists

Wave 3 added useful capabilities, but the implementation is still too close to a collection of administrative forms and technical controls. The owner likes the direction, visual identity, and selection functionality, but the interaction quality and visual validation are not acceptable for a consumer SaaS. This is not a request for more features or another restyling exercise. It is a request to remove friction, fix layout correctness, and make the existing functionality feel coherent, responsive and intuitive.

**Product principle: manipulate the object itself. Show the result while the user is interacting, not after submitting a command.**

Use Google Photos as a reference for gallery geometry, selection and background activity; use the familiar behavior of modern sortable photo collections for reordering. Retain 7book's original chunky display font, warm background, colorful memory cards, two-tone contrast and offset hover shadow. Do not copy another product's brand. Photographs should dominate the working interface; controls should recede until relevant.

This brief supersedes conflicting presentation and interaction requirements in Wave 3 (particularly persistent detail drawers, two-button view toggles, earlier/later controls, and permanent drop targets). Preserve the underlying data integrity, accessibility, automatic processing, credit/lifecycle plans for Wave 4, existing print layouts, cached analysis, manual picks and stack overrides. Do not rewrite the backend merely to redesign the UI. Inspect the actual checkout before choosing file paths or libraries.

### Evidence from the owner's four screenshots

1. Project gallery: date labels overlap image content; date sections occupy huge mostly empty rows; a nested scroll area cuts off photos; a plus badge is used for selection; the activity counter occupies sidebar navigation. The header shows 0 photos while the grid visibly contains photos. The screenshot establishes the symptoms, not their underlying causes.
2. Google Photos reference: compact chronological photo rows, date headers in normal flow, circular check selection affordances, a single check for a date group, restrained corner badges, and multiple short date groups occupying one horizontal row when space permits. Use this interaction pattern rather than a plus sign or form-based selection.
3. Memory detail: persistent filename, several labeled action buttons, checkboxes, focal point sliders, explicit save buttons and a large story form below the photographs. The memory's main editing experience feels secondary to photo configuration. Remove this presentation.
4. Memory board: oversized colored rows containing tiny images and vast empty space; separate Compact and Expanded buttons; Earlier/Later buttons; a permanent drop zone at the bottom; unsorted photos appear grayscale even though they have not yet been picked. The owner also reports explicit 'Move here' boxes during drag and drop. Replace those with live spatial rearrangement.

These are owner-provided observations and screenshot findings, not an independent inspection of the current source. Codex must reproduce them in the actual browser before changing components.

## 1. Interaction design rules (apply across the application)

- One primary action per context. Secondary actions appear in an icon toolbar, context menu, hover/focus overlay or small contextual popover. Do not add a new card, form or visible button for every capability.
- Prefer direct manipulation: click the displayed title to edit; drag a photo to move it; drag a memory to reorder it; click a date chip to pick a date. Use autosave with undo rather than repeated Save buttons.
- Use familiar, recognizable icons for selection, close, expand/collapse, scrolling, more actions, favorite/keep, drag, stack and activity. Use consistent icon family, optical size and stroke. A plus means add/create, never select. Keep text where meaning would otherwise be unclear, particularly destructive confirmations, upload, export and billing.
- Do not show disabled controls that offer no meaningful action. Reveal controls on proximity/hover/focus where appropriate, with an accessible touch alternative. Do not hide essential actions from keyboard users or depend on hover on mobile. Icon controls have descriptive accessible names, focus indicators, tooltips on hover/focus, and comfortable hit areas (aim for 44 CSS pixels on touch).
- Every screen has one intentional vertical scroll owner. Horizontal scrolling is reserved for genuine photo strips. No page-within-page scrolling for a basic chronological gallery; no arbitrary fixed-height cards full of blank space.
- Reuse a small set of UI primitives. No unnecessary headings, repeated counts, repeated navigation, excessive borders, nested cards, or redundant labels. Chunky typography is for identity and important headings, not every small UI label.
- Motion communicates spatial continuity. Use short, interruptible transitions and reduced-motion alternatives. Avoid animating large lists on initial load or introducing delays between a pointer action and its visual response.

## 2. Rebuild the photo gallery around date-grouped photographs

### 2.1 Geometry and scrolling — P0 bug fix

Audit the existing virtualized grid first. Look for stale item measurements, estimated row heights smaller than rendered content, absolute-positioned tiles, layout changes without remeasurement, duplicate date headers, width calculations that ignore padding/gaps, and image aspect ratio changes after decoding. These are hypotheses, not established root causes.

Render date headings and photos in a predictable layout. A heading occupies its own measured space above its group's photos. A group's bounds include its heading, thumbnail rows, internal spacing and trailing gap. No element may overlap adjacent groups. A sticky date indicator, if used, belongs in a dedicated sticky layer, not over photo content or duplicate inline headings.

Use a responsive photo-first layout with stable thumbnail heights and widths derived from intrinsic aspect ratio. The target is Google Photos-style justified rows and compact day groups: groups with few photos may sit side by side when there is adequate room, each with its own heading. Larger groups wrap into rows. Preserve reading order by date and then photo. On narrow screens groups can stack naturally. Never stretch a single photo to fill an otherwise empty row, or force an entire full-width row/card for every isolated photo on desktop. Maintain useful thumbnail sizes; use bounded cropping for extreme panoramas instead of unreadably thin tiles.

For virtualization, choose a measured row/section packing strategy compatible with dynamic width, variable group sizes and stable IDs. If necessary, replace broken virtualization with a correct non-virtualized baseline, then reintroduce tested virtualization for large libraries. Measure with ResizeObserver or the library's supported dynamic measurement API. Reserve thumbnail dimensions before decode. Recompute on viewport changes, font loading and filter changes; maintain a stable scroll anchor. Do not hide layout bugs using clipping or negative margins. Use lazy thumbnail loading and small derivatives, not full-resolution originals.

Unify All photos, project Photos, and library picker behavior through the shared gallery. Use one authoritative project query/revision for counts and attachments; live upload/processing events update cached data consistently. Distinguish optimistic pending attachments from confirmed counts; never display 0 photos alongside confirmed photos.

### 2.2 Selection, not checkboxes or plus buttons

- Default: unobstructed photo tiles. On hover/focus, show a circular outline/check at top-left. Clicking the circle selects the photo and enters selection mode. In selection mode, the whole tile toggles selection; selected tiles show a filled contrasting circle with check, a subtle visual selected treatment, and no destructive change to the image geometry. A normal tile click outside selection mode opens a lightbox.
- Date group header: one circular selection control, with selected/mixed/unselected state. Clicking it selects/deselects the group's photos, including virtualized or unloaded items in the current scope. No 'Select 1 photos' text buttons. Preserve the existing stable-ID range-selection semantics: shift ranges, multiple independent ranges, Cmd/Ctrl toggles, counts and hidden selections. Escape clears/exits selection. Touch long press enters selection mode. Never conflate selection with the seven book picks.
- Selection toolbar: only while selecting, show selected count, clear/close, and relevant bulk action icons. Destructive actions are clearly labeled in their confirmation. Keep selection through scrolling and preserve unrelated ranges. Dragging a selected photo moves the selected group where meaningful; dragging an unselected photo moves that photo only.
- Use restrained badges: processing ring, stack count, keeper/star, and metadata attention dot when relevant. Do not put filenames, explanations or healthy metadata underneath each tile. Badge placement must not cover selection or each other.

### 2.3 Lightbox instead of a permanent inspector panel

Clicking an image opens a simple overlay lightbox: large image, close, previous/next when available, and small contextual icons for relevant actions. Keyboard arrows navigate, Escape closes, focus returns to the original tile, swipe on touch, and underlying scroll position is preserved. No persistent side panel that squeezes the grid. A lightweight info popover can show date/place, rating and stack; technical filename/EXIF only behind an optional Details action. Open calendar or map only when changing date/place. Show similar shots in a filmstrip or compact comparison overlay. No network request merely for opening a cached photo.

Remove focal point sliders, focal point save controls and technical coordinate editing from normal user-facing surfaces. Use the automatic crop/focal behavior by default; preserve existing saved focal data. Only if testing shows an important crop correction is necessary, implement a direct drag-to-reframe interaction on the photo itself in a later approved iteration, not two numerical sliders.

## 3. Memory board: the live spatial model

### 3.1 Layout and controls

Keep a compact card view and expanded horizontal-strip view, but use a single toggle icon reflecting the current state/action, with tooltip and accessible label. Animate between the two layouts using shared stable memory/asset IDs and layout transitions. Preserve selected memory, scroll anchor and board state. No two labeled mode buttons.

Expanded view is a sequence of efficiently sized memory rows. Header contains inline title, date/location chips, pick count and unobtrusive contextual tools. Photo strips use meaningful thumbnail size and consistent spacing; row height reflects actual content instead of fixed oversized panels. Compact view keeps the existing character and hover treatment. Don't turn every row into a large solid block of empty color. The colors are accents and intentional card surfaces, not a substitute for content.

Horizontal strip arrows appear near the relevant edge only when there is actual overflow in that direction (using measured scrollWidth/clientWidth and scroll position with tolerance). On hover/proximity or keyboard focus, reveal the appropriate arrow. At the left edge omit previous; at the right omit next; if all photos fit omit both. Support wheel/trackpad horizontal movement, touch swipes and keyboard. Scroll arrows are not memory reorder controls.

Remove the visible Earlier/Later buttons. Reordering happens by dragging the actual memory row/card. Provide keyboard sortable controls or an accessible contextual move action for users who need an alternative, not persistent duplicate buttons.

### 3.2 Live drag and drop — mandatory, not a cosmetic improvement

The owner explicitly rejects 'Move here' boxes, assignment dropdowns, permanent drop lanes, and a drag interaction that only changes state after release. The user should see where the item is going continuously.

Memory reordering:
- On pickup, the actual card lifts with a restrained shadow and follows the pointer (or a faithful drag overlay). Its source footprint is represented by the moving layout, not a giant empty placeholder or text target.
- When crossing a sibling's meaningful insertion threshold, that sibling and the surrounding rows slide into their new positions immediately. The board presents the proposed order before release. Move through multiple rows fluidly; use auto-scroll near viewport edges. Avoid flicker when hovering boundaries (hysteresis or stable collision rules).
- Release settles into the displayed position, then persists that order. Escape/cancel restores the initial arrangement. Keyboard pickup/movement/drop uses the same visible reorder behavior and accessible announcements.

Photo movement:
- Drag the thumbnail itself; show a real thumbnail preview following the pointer. For a multiselection, use a compact stacked preview with count, not dozens of separate floating tiles.
- Within a memory, surrounding thumbnails slide aside and a photo-sized insertion space opens at the prospective index. Across memories, the destination strip opens the same space and visually previews the incoming thumbnail at the right position. Source layout closes its gap or retains an appropriate minimal footprint. The destination memory's existing card can receive a subtle highlight; do not render a 'Move here' box.
- Auto-scroll the vertical board and the destination horizontal strip as needed, with bounded speed and predictable behavior. Preserve pointer tracking through scrolling. Nested collision detection must prioritize photo insertions over memory reorder. Dragging a photo must never reorder the entire memory; dragging a memory must never inadvertently move its photos independently.
- Drag into a gap between memory cards to create a new memory: only while dragging, open an inline new-card preview with the dragged thumbnails and neighboring cards sliding apart. No persistent drop zone and no second creation dialog. The preview makes the new memory intention clear (e.g. a small plus and 'New memory' inside that temporary card only). Dropping on a real card assigns to it; dropping into a deliberate inter-card gap creates. Use a threshold and distinct visual treatment to prevent accidental creation. Support the unsorted group as a genuine source and destination, not an assignment form.
- Dragging selected photos from several memories moves the intended set, preserving their stable relative order. Moving within the same memory changes only the intended order. Distinguish candidate order from selected/pick order. If the strip represents all candidates, do not implicitly replace a keeper just because an incoming candidate landed next to it.
- On successful drop, persist a single atomic move/reorder transaction. While dragging, keep a client-side projection; no API calls or regrouping on every pointer movement. Reconcile server revisions on drop. Optimistic UI must roll back or offer recovery if save fails. Undo restores the affected memberships/order, pins and stack overrides where valid. Show a small undo toast, not a success modal. Do not silently discard a manual pin or exceed seven picks/one per stack. Existing automatic jobs must not overwrite manual decisions after the move. Avoid automatic story regeneration or additional AI charges on each move.
- Use stable IDs, clear drag sensor activation thresholds (do not start a drag from normal click/scroll), pointer/touch/keyboard support and robust handling of virtualized items. Choose the existing sortable library if it supports the above; otherwise evaluate an appropriate replacement in a small browser spike. Use performant transforms/FLIP or equivalent, not a full list refetch per movement. Handle reduced-motion without losing visible placement feedback.

**Definition of done:** a browser recording shows a card changing positions while still held, a photo moving between strips while still held, multiple neighboring items sliding aside, a temporary new memory taking shape before release, and cancellation restoring the original positions. A unit test of a move endpoint or a screenshot after release alone does not satisfy this requirement.

## 4. Memory detail: put the story at the top

The memory itself is the editing surface. Remove the separate bottom 'Memory story' form. At the top, show the actual title and description, date/place, and a small thought-cloud icon at the top right. Click title/description to edit in place; autosave with subtle status, Escape to cancel, and recovery on failure. No separate Save picks or Save note required for ordinary actions. Picks and other safe changes autosave individually/transactionally. Preserve explicit draft/apply for AI suggestions that would replace edited prose.

Thought cloud: click the icon to expand a small animated anchored panel (responsive sheet on mobile if needed). Prompt naturally: 'What do you remember?' One private note input, autosave, a single regenerate-story control (sparkle icon with clear text or tooltip). No duplicate regenerate controls elsewhere. Keep note, story status and regenerate action together. Expansion must not obscure the title or hide important controls, and should collapse naturally on Escape/outside click without losing notes. While writing, show a calm progress state with real job status; close/reopen does not cancel. Cancel only through a contextual action if supported. New suggestions appear inline at the top, with Apply / Keep mine and an undo path. Never overwrite edited text on a late response.

Automatically validate text fit in the background and inline. Remove the separate 'Check text fit' button. If too long for the fixed book spread, show a small actionable warning near the relevant text; do not silently truncate. Preserve first-person story guidance, private context, snapshot-based exports and existing backend AI/cost controls.

Photo curation: use thumbnail overlays for keeper/pin and selected state; a small star/hero action where appropriate; more menu for uncommon actions. Stack badge opens comparison, supports split/merge and choosing representative. No full card of buttons under every image. Picked photos are full color; unpicked alternatives may be subtly muted only once a real selection has been made. Pending and unsorted photos remain full color, with appropriate status. Muted does not mean disabled. The seven-pick constraint and manual overrides remain intact. 'Leave memory out of book' moves into contextual memory menu, with undo. Filenames, ranking detail and technical metadata remain accessible on demand.

## 5. Activity: a floating utility, not navigation

Remove Activity from the left sidebar. Keep its good existing functionality and durable live status. Place a compact floating activity button/pill at the bottom right of the authenticated workspace (adjust for safe areas and mobile navigation). It appears while uploads/processing/exports are active, recovering, or have actionable failures, and briefly for new completion. It shows an actual count/status, not fabricated ETA. Clicking opens an anchored activity overlay, not a navigation page or persistent right rail. Expand current task groups to see real completed/running/waiting stages; collapse without interrupting work. Dismiss completed events without deleting their records; optional history entry in the profile/menu. Do not stack multiple floating widgets on the same screen edge.

Activity is account-wide across routes; preserve reconnect and catch-up behavior from Wave 3. Auto retries remain automatic. Differentiate actual transfer bytes from completed processing steps and avoid fake percentage smoothing. Never expose Kafka/LLM terminology. Hide the floating control when there is no active or unread relevant activity. Wave 4's notification inbox is a separate durable communication surface; do not duplicate activity as sidebar navigation.

## 6. Codex must validate the rendered product, not just the build

This is the highest-priority delivery change. A successful build, typecheck, isolated unit test or screenshot of only the happy path is not evidence of acceptable layout. Browser evidence is mandatory. Use existing Playwright setup or add it. Use synthetic/licensed test images rather than private customer photos in committed evidence. Do not store credentials or private photos in repository artifacts.

### 6.1 Fixture matrix

Test at desktop widths 1440, 1280, 1024, mobile 390 and 320 CSS px, and at 200% browser zoom where applicable. Include zero photos; one photo; five photos on separate dates; many one-photo dates; dates with 2/3/10/50 photos; mixed landscape/portrait/panorama; 500+ assets; delayed images/fonts; unknown dates; long translated headings; no overflow and extreme horizontal overflow; partial/complete processing; 1–7 picks plus alternatives; empty/unsorted memory; long titles and story drafts. Test All photos, project Photos, library picker, compact board, expanded board, memory detail and activity on each relevant responsive size. Refresh, filter, resize, scroll deep into the list, navigate back, then repeat.

### 6.2 Automated geometry assertions

- For mounted date groups, heading bottom <= first photo top (within rounding tolerance); groups' measured content rectangles do not overlap adjacent groups sharing the same column; distinct horizontally packed groups do not overlap; photos fit their allocated row bounds and content width. Exclude intentional badges and sticky overlays from generic checks, but test their own bounds separately.
- Assert no unintended page horizontal overflow, no clipped critical text or controls, no duplicated date heading, no nested vertical scrollbar for the gallery. Check image/date geometry after font and image decode, resize, virtualization recycle and filter changes. Verify date groups remain contiguous in reading order.
- Verify actual project count matches attachments including live updates. Check selected count and indeterminate group states after virtualization and disjoint range selections.
- Verify scroll arrows only exist/become operable in directions with real remaining content. Verify there are no persistent Earlier/Later, Compact/Expanded text pairs, focal sliders, Save note, Move here boxes or redundant permanent drop zones in primary views.
- Verify dragging visibly updates sibling geometry *before mouseup*; test with intermediate pointer moves and `getBoundingClientRect`/transforms, not only Playwright's dragTo result. Verify preview index, auto-scroll, cross-memory movement, multiselect, creation gap, cancel, failed persistence and undo. Simulate rapid reorders, delayed server responses and a late processing result. Assert one mutation per committed operation and zero on hover/cancel.
- Test keyboard and touch equivalents, focus visibility/restoration, accessible names, reduced-motion, no keyboard traps, and target sizing. Run accessibility checks on the core screens and overlays.

### 6.3 Required visual review artifacts and launch gate

Generate screenshots at each main viewport before and after fixes. Also capture screenshots during live drag (pointer held, neighboring items displaced), selection (mixed date group), open lightbox, cloud expanded, active activity overlay, and strip at both boundaries. Produce short Playwright recordings or equivalent browser video for memory reorder and cross-memory photo moves. Keep snapshots and synthetic fixtures reproducible. Review actual rendered PNGs visually, not merely DOM or screenshots' filenames. Inspect full-page images and zoomed crops around date groups, badges, story cloud and scroll controls. Record any residual layout problem and fix it, then rerun. Do not use screenshot baseline regeneration as a way to bless regressions.

Create `docs/wave-3-1-ux-audit.md` (proposed path) with a table of each owner's reported issue, root cause verified in code, changed behavior, relevant test and evidence path, and pass/fail. Include environment, viewport, seed fixtures, commands, known limitations. If browser/video validation cannot run in the current environment, report the blocker and leave that gate open. Do not claim completion from compilation. No acceptance without a clean visual review and live-drag demonstration. Owner review of representative screenshots/videos is a final UX signoff, not a substitute for Codex's own testing.

## 7. Implementation sequence

1. Reproduce and fix gallery geometry and stale counts first. Establish reusable fixture and browser geometry tests; validate real rendering before expanding scope.
2. Consolidate gallery selection, badge rules and lightweight lightbox. Remove redundant controls and sidebar Activity; implement floating overlay.
3. Build a focused live-sortable prototype using existing memory data. Validate pointer-held movement, collision logic, cross-strip sorting, creation gap and auto-scroll. Integrate transactional persistence, undo, keyboard/touch and existing selection constraints.
4. Redesign memory header and thought cloud; remove forms, sliders and save buttons from the primary experience. Consolidate compact/expanded and contextual photo actions.
5. Run entire fixture matrix, review screenshots/videos, test data integrity and regression paths, update audit and produce a reviewable final result. Preserve working Wave 4 integration seams; do not introduce billing/lifecycle changes in this correction.

**Final instruction to Codex:** implement the changes, not just write an audit. Favor fewer, better controls. Eliminate command-driven UI where a direct spatial interaction is possible. Do not claim a feature is polished unless its actual in-browser behavior and layout have been validated. The user's standard is a consumer product that feels natural on first use, not a demonstration of every backend capability.
