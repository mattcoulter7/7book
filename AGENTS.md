# 7book repository instructions — UX contract

7book is a consumer photo-book SaaS, not an admin console. Photos are assets, memories are the editable content, and books are generated from memories. Preserve the single 7book style and playful chunky identity. Give each memory the pages its selected photos need. Each page belongs to one memory, with room for full-page photos and small place and trip captions. Never expose infrastructure choices to ordinary customers.

## Non-negotiable UX rules
- Prefer direct manipulation: edit the displayed title, select photos on the photo, pick a place on a map, move objects by dragging them. Do not add a form, explicit save button, modal, inspector, dropdown or permanent control when an existing object can express the action safely.
- Photos dominate. Dense, responsive aspect-aware galleries; no overlapping date headers, clipped controls, accidental nested vertical scrollbars, unjustified blank panels or inconsistent counters. Use normal document flow where possible; virtualized rows must measure actual height.
- Use familiar circular check selection, range selection and date-group selection. A thumbnail click opens a lightbox when not selecting. Do not conflate selection, inclusion in the book, processing or drag state.
- Dragging must show the destination before release: drag preview, moving siblings, live insertion and undo. No persistent “Move here” targets or assignment forms. Provide accessible non-drag alternatives without cluttering the normal view.
- Inline edits autosave and preserve local changes on failure. Put personal story context and regeneration in a small animated thought cloud at the memory header. Never show focal-coordinate sliders or separate save/check-text-fit controls by default.
- Contextual controls: one stateful expand/collapse icon; scroll arrows only where overflow exists; hover/focus/touch alternatives; tooltips and accessible names. Do not replace important actions or legal/payment disclosures with ambiguous icons.
- Background work begins automatically after authorized ingestion. Never fake progress or require users to retry transient backend failures. Show meaningful, accurate activity in a collapsible overlay, not a permanent infrastructure navigation item.
- Keep the persistent sidebar and bottom profile menu. Use a calm, colorful, coherent design system; do not invent a second visual language or add generic dashboard chrome. No LLM/provider/queue terminology in consumer screens.
- Accessible keyboard and touch paths, reduced motion, visible focus, safe undo/confirmation and truthful copy are required. Never sacrifice user control, privacy or billing consent to simplify a screen.

## Required workflows
For changes that affect visible UI, interaction, user-facing state/copy, notifications, loading, billing, exports or responsiveness, read `docs/ux/PRODUCT-STANDARD.md` and relevant `docs/ux/PATTERNS.md`; use `$7book-ux-design` before editing and `$7book-ux-implement` during implementation. Before completion use `$7book-ux-verify` and review against `docs/ux/ACCEPTANCE.md`. Read the relevant entries in `docs/ux/REGRESSIONS.md`. For review tasks use `$7book-ux-review`.

For backend-only work determine whether timing, errors, counters, lifecycle, permissions, cost or other customer-visible outcomes change; if so apply the relevant UX checks. Otherwise document why not and run appropriate engineering tests. Do not mandate browser screenshots for truly invisible changes.

## Definition of done
Build/typecheck/unit tests are necessary but not sufficient. For changed user journeys run the actual app with representative data, inspect screenshots across required viewport sizes, exercise mouse/keyboard/touch as relevant, capture in-flight interactions and test negative/edge states. Verify durable results after reload. Use automated geometry/behavior/accessibility assertions in addition to visual inspection. Do not approve new screenshot baselines solely to make tests pass. Record evidence and limitations using `docs/ux/REVIEW-TEMPLATE.md`. If browser or required verification is unavailable, report BLOCKED/UNVERIFIED, never “done”. Do not claim evidence you did not observe.

## Code review rules
Flag as blocking: overlapping or inaccessible UI, incorrect counts or misleading progress, lost user edits, unsafe billing/deletion/privacy behavior, regression of direct manipulation into forms, or drag/drop with no visible destination. Flag material visual/interaction regressions with concrete evidence and reference the violated standard. Do not manufacture speculative findings or require unrelated redesigns. Existing legacy violations in untouched screens are backlog items unless they prevent the changed journey from working. Do not silently weaken these rules, skip tests or alter approved visual baselines without explicit justification and review.
