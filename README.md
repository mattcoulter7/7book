# 7book — Codex UX governance suite

Version 1.0 · Permanent product standards, not another feature wave.

See the [deployment guide](docs/deployment.md) to publish Docker Hub images from a GitHub release, deploy them with Compose, or enable hosted Gemini.

## Purpose
Make the default result of every Codex task a consumer-grade, photo-first, playful and intuitive product. Apply this to new features, refactors, backend changes with visible consequences, fixes and reviews. Waves describe what to build; this suite governs how it should feel and how to prove it works.

## Installation (one time)
1. Unzip this bundle outside the existing 7book checkout. Start Codex in the real repository. Do not overwrite an existing AGENTS.md, test config or workflow blindly.
2. Give Codex the prompt in `INSTALL.md`. It must merge the supplied root instructions with existing ones, install the skills under `.agents/skills/`, and copy `docs/ux/` into the repo. Keep existing architecture, security and commercial requirements.
3. Adapt the test helpers and CI template to the actual routes, fixture loader, auth, package manager and existing test conventions. Wire required checks to branch protection. Do not mark a template as a working gate.
4. Run a fresh Codex session at repo root and confirm it sees the merged AGENTS.md and the skills. Also inspect nested AGENTS.md / AGENTS.override.md for conflicts. Run the negative-control checks described in the acceptance standard.
5. Commit the governance files and known-good fixtures. Keep customer photos, cookies, payment data, auth state and secrets out of screenshots, traces and Git. Use synthetic or licensed test photos.

## Contents
| File | Purpose |
|---|---|
| `AGENTS.md` | Always-on, concise instructions and review rules |
| `docs/ux/PRODUCT-STANDARD.md` | Brand, interaction and accessibility contract |
| `docs/ux/PATTERNS.md` | Concrete gallery, memory, activity, billing and import patterns |
| `docs/ux/ACCEPTANCE.md` | Test matrix, evidence, blockers and release gate |
| `docs/ux/REGRESSIONS.md` | Known historical failures and anti-patterns |
| `docs/ux/REVIEW-TEMPLATE.md` | Evidence and independent review record |
| `.agents/skills/7book-ux-design/SKILL.md` | Pre-implementation interaction design |
| `.agents/skills/7book-ux-implement/SKILL.md` | Implementation workflow |
| `.agents/skills/7book-ux-verify/SKILL.md` | Browser and regression validation |
| `.agents/skills/7book-ux-review/SKILL.md` | Independent critical review |
| `integration/` | Playwright helper, fixture contract, CI starter |

## Routine use
You need not paste the full style guide every time. Ask for your feature normally. For a larger change, use: “Implement [feature]. Follow AGENTS.md and the 7book UX skills. Do not call it complete until the UX gate passes.” For an audit, use `$7book-ux-review` on a diff and its browser evidence. For a dedicated visual regression pass, use `$7book-ux-verify`.

Keep the root file short; detailed standards live in the docs and skills. The instructions guide Codex but cannot guarantee obedience. Real enforcement requires working tests, required CI checks, and an approval rule for changed visual baselines. A green test suite cannot certify taste or usability by itself.

## References
- Codex repository instructions: https://developers.openai.com/codex/guides/agents-md
- Codex skills: https://developers.openai.com/codex/skills
- Repo-local skills and mandatory triggers: https://developers.openai.com/blog/skills-agents-sdk
- Repository-aware Codex review: https://developers.openai.com/blog/custom-code-review-rules-for-codex
- Playwright screenshots: https://playwright.dev/docs/test-snapshots
- Playwright traces: https://playwright.dev/docs/trace-viewer
- Accessibility: https://www.w3.org/WAI/WCAG22/quickref/

Source of product decisions: the 7book discussions from Waves 1–4 and Wave 3.1 feedback, including the gallery/date overlap, selection reference, memory form and memory-list screenshots. Current repository implementation was not inspected; integration paths and selectors below are contracts to map onto it, not claims about its existing code.
