# Wave 4 verification

**Release status: BLOCKED.** This record tracks the local recovery and the conditions for a hosted release. The starting checkout was Wave 3.1 commit `b994c3e` with the unfinished Wave 4 implementation and its prior verification notes in the working tree.

## Intent and interaction

- Check credits before adding photos. Top-ups are one-time Stripe payments at A$0.15 per successful new photo. Billing shows a durable history of credits purchased and spent.
- Use the existing book preview to turn pages, enlarge the book, and control the cover and closing page independently. The automatic cover uses the highest-rated selected photo. The chosen page composition is shared with PDF export.
- Curation chooses up to seven distinct photos automatically. Manual picks and pins are respected. The lightbox shows the 7book assessment and has an autosaving photo note. Shift-selection uses the order shown in the gallery.
- The floating Activity overlay shows real work, estimates from recent service-wide measurements, and cancellation for a photo or an upload. Estimates are approximate because priority and throughput can change while a photo waits.
- Original photos are private. Screen views use thumbnails. PDFs use full-resolution data. Per-photo camera metadata determines capture time and customers do not need to set an account or book timezone.

## Wave 4 audit

| Brief | Recovered and extended | Remaining release validation or engineering |
|---|---|---|
| §1 Commercial surfaces | Pricing, help, contact, status, legal route wiring, billing, archive and persistent account navigation. One-time credit pricing and Melbourne founder copy | Publish approved legal and support information. Exercise the live checkout disclosure and geographic eligibility controls before accepting customer payments |
| §2 Stripe | Connected 7book sandbox. Accepted official hosted one-time Checkout planner. Active 100-credit A$15 sandbox price. Durable signed inbox, server-owned catalog validation, idempotent grants, refund and dispute handling, pending-order reconciliation | Give the application sandbox runtime credentials and a test webhook listener. Verify actual Checkout, SCA, asynchronous methods, receipts, refunds, disputes and live/test isolation. The fixture covers application logic with canonical object responses |
| §3 Credits | Account-serialized grants, reservations, spends, releases and reversals. Purchased balances carry forward. Credit history stores photo names independently of deleted assets. A refunded reservation retires against the refund target | Verify provider cost, concurrency and margins under a representative hosted load. Add audited operator adjustments and configure reconciliation alerts |
| §4 Identity | Authentik OIDC keys by issuer and subject. Hosted enrollment requires a verified email. Self-hosted owner enrollment remains available | Verify actual Google/Microsoft sign-in and safe account linking, address change, password recovery, security notices and operator MFA with the configured broker |
| §5 Abuse and privacy | Account-bound data routes and files, private assets, bounded uploads, project/story/export quotas, provider attempt caps and worker fairness. Dependency updates reduced the production audit from nine findings with two high to five moderate and one low | Complete abuse and cross-tenant regression matrices, distributed limits, production startup checks, remaining dependency review and security sign-off |
| §6 Lifecycle | Reversible inactivity, session revocation, protected purchased balances and pending payments, book/library restore, withdrawal of closure request, account JSON and original-photo ZIP export. Dry-run report | Complete automated book and orphan retention, reactivation notices, hold/tombstone processing, approved erasure and restore drills. Operations must avoid destructive rollout until the policy, migration dry-run and notice conditions are met |
| §7 Notifications | Canonical in-app events and email outbox. Real payment, ZIP, archive, credit wait, inactivity, closure and export triggers. Earlier Mailpit evidence recorded transport acceptance in the checkpoint | Complete security and ready-to-export/batch events, delivery/bounce/complaint suppression, category controls and sender-domain verification |
| §8 Imports | tus, folder/sidecar flow, bounded ZIP scan, exact account deduplication, Google Picker behind default-off prerequisites and Apple device guidance | Real approved Google consent, resolution and metadata proof, reconnect and pagination. Broader interruption, storage and iOS/macOS validation |
| §§9–13 Release | Additive migrations, an isolated hosted fixture, self-host mode, test-only Stripe work, approved policy gating and aggregate ops reporting | Owner legal and finance sign-off, production deployment controls, audited operator roles, backups and restore drill, benchmarks, controlled beta and launch approval |

## Verification evidence

| Scenario | Environment | Evidence |
|---|---|---|
| Credit-only ledger and signed webhook replay | Isolated PostgreSQL `wave4_ux`, real Stripe SDK signatures with provider response fixtures | Passed first-time credit gating, 51-way reservation contention for 50 purchased credits, async settlement replay, refunded reservation release and repeated full refund |
| Stripe catalog and plan | Connected 7book sandbox | Sandbox price and planner response recorded in the [Stripe plan](stripe-integration-plan.md) |
| Archive import and image orientation | Windows image service and synthetic JPEG/HEIC fixtures | Real preparation and orientation checks passed. tus ZIP import reused exact bytes, kept the original and thumbnail, and stopped its batch during the credit wait. The authenticated originals ZIP downloaded successfully |
| Book export with both end pages disabled | Real local image service, Chromium renderer, authenticated export endpoint | The PDF has two 720×576 point pages, facing-page display preference and seven 4032×3024 photo samples |
| Gallery and book feedback | Production build in Chromium at 390, 768, 1024, 1440 and 1920 CSS px with synthetic photos | Passed cross-date Shift selection, automatic picks and move Undo, photo note persistence, credit-history persistence, estimate display, cancellation and page-option persistence. Gallery geometry and document overflow assertions passed |
| Page turning and enlarged preview | Chromium mouse and touch, Firefox and WebKit keyboard and reduced motion | Checked page geometry during cover-to-closing drag, focus after turning and after closing the enlarged view, and actual progress before release. Reviewed screenshots and recorded pointer motion in `book-preview-trace.zip` |
| Accessibility | axe-core in Chromium | No violations in the automated scans of the book preview, rated-photo lightbox and billing screen. Keyboard and touch paths were exercised separately |
| Billing and account closure | Chromium, five widths | Inspected mobile billing and desktop pricing and closure captures. Account closure request and withdrawal were exercised with a fixture account |
| Notification parity | Local Mailpit via real SMTP | The payment notice arrived with the matching in-app subject and provider Message-ID |

Independent review reproduced interactions involving dragging standalone pages, keyboard focus during turns and returning focus from enlargement. It also found race conditions around batch cancellation and refunded reservations and a lost Undo after automatic curation. The follow-up run exercised those corrections. Screenshot inspection at 768 and 1024 CSS px also caught the Activity button covering Edit memory. The latest run verifies their bounds are disjoint and the corrected screenshots were reviewed.

Typecheck, all 16 unit tests, the production Next build, Compose configuration validation and the full Wave 4 fixture passed. The browser fixture was run with `node --env-file=.local/wave4.env --import tsx evals/wave4.ts` and local image, renderer, cross-browser and axe checks enabled. The isolated operations report found zero reservation drift. Evidence is under `.local/wave4-feedback-evidence`. No approved screenshot baselines were changed.

The prior Stripe OAuth attempt was blocked by automatic approval review. That blocker was resolved for the planner and the sandbox catalog in the resumed run. There was no production deployment, live payment or cleanup of production data.
