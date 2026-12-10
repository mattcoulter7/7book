---
name: 7book-ux-implement
description: Implement a 7book UI, interaction, UX fix, shared component or user-visible backend change following the product standard.
---

# 7book-ux-implement

Read design intent and relevant patterns. Reuse shell, tiles, tokens, overlays and motion. Start with a real reproduction or failing assertion for a regression. Implement state and server contract together: no fake status, silent overwrite, duplicate charge or lost edits. Prefer normal flow over magic offsets; if virtualizing measure rows and invalidate on resize. Use live layout projection for drag with optimistic commit/rollback/undo; add accessible alternative. Remove superseded controls rather than leaving duplicates. Use inline autosave with conflict handling. Add focused tests, then invoke $7book-ux-verify. Do not add unrequested features, replace architecture or weaken checks to obtain green builds.

All `docs/ux/` references are relative to repository root. The current task and AGENTS.md determine scope.
