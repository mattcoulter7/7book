# Current product and deployment operations

7book uses one place-day book model and one customer experience. All owners use automatic place resolution following their authorised photo and context imports. Migration history, archived editorial decisions and frozen exports remain available for recovery and audit.

## Operational configuration

| Setting | Effect |
|---|---|
| `PLACE_PUBLIC_LOOKUP` | Enable the configured public place provider, subject to its budget and the permitted evidence disclosure. |
| `PLACE_SPATIAL_LOOKUP` | Use the installed local regional place index when its data are available. |
| `PLACE_SELECTIVE_VISION` | Permit new selective photo evidence only with the owner's consent and separate applicable processing approval. |
| `GEOAPIFY_DAILY_LIMIT` | Cap the installation's daily public place requests. The current Matt limit is 2500 per day. |
| `AI_PRIVACY_MODE` | Describe the installation's configured local or external AI route and associated disclosure. |

Operational pauses are durable service settings. Use the existing domain commands to change them. Migration 097 preserves existing pauses and explicit selective vision consent. Migration 100 archives the eight superseded keys with their original values and timestamps in `historical_service_setting`, then removes them from active configuration. Keep existing OAuth credentials and encryption material needed by authorised Drive and Photos imports.

## Publish and deploy

Follow [the release pipeline](deployment.md) and the acceptance matrix. Every release publishes matching application, rendering and image-processing artifacts only after its required CI succeeds. Deployment pins that exact release. User-facing editorial work remains protected while the background workers run.

On Matt, use the existing home-lab repository's SOPS-managed Kustomize overlay. Render through the established in-memory decrypt/render pipe. Apply only the selected 7book configuration and workloads. Verify the expected node, 7book namespace, image digests and data mounts. Keep shared service configuration and the live encrypted credentials in place.

1. Observe the currently deployed version and healthy services. Audit the affected legacy data, sharing, export files and queued processing using aggregate counts.
2. Confirm the published artifacts exist, sufficient storage and existing backup credentials. Stop web, worker, renderer and image writers and wait for all their pods to terminate.
3. Create a fresh database snapshot and verify the downloaded backup digest and archive integrity. Prepare a matching object-store recovery archive. An earlier verified full archive is reusable if a read-only comparison verifies the entire current store's directory paths, entry types, permissions and file bytes against that archive. A changed or unreadable store requires a new verified object backup. The database backup and object archive must describe the same stopped data.
4. Apply the pinned release configuration. Run the forward-only migration to completion. Inspect the migrated existing books, retained editorial history, protected decisions and sharing grants before restarting writers.
5. Start all services, await readiness, verify package version, image digests, schema migration status and HTTPS. Exercise an isolated authorised account through upload, context, editing and real export. Confirm retained downloads exist and inspect aggregate queue and assessment usage.

Preserve the backup pair and the release-specific manifests for recovery. Keep the latest deployment and original data intact if a check fails; investigate the affected path and repair forward where necessary.

## Pause and recover

`node --import tsx scripts/place-matching.ts audit` reports the background placement controls and counts. The `pause` and `resume` commands control automatic matching during operational recovery.

`node --import tsx scripts/context-details.ts audit` reports the context state. Use `pause-grants` or `pause-writes` independently when investigating a context issue. The matching resume commands release each pause after verification. Existing imported data, manual corrections, private aliases, owner scope and frozen exports remain governed by their persisted permissions and provenance.

For an identified erroneous receipt, use `audit-receipt <owner-id> <receipt-id>` against a recovery copy before a scoped `retract-receipt <owner-id> <receipt-id>`. The retraction protects later manual edits and unrelated evidence and schedules only eligible recalculation.

Forward-only upgrade recovery uses the verified migration journal and backups. An earlier application image may run only where its database and stored data are demonstrably schema-compatible. Rehearse restoration on an isolated database and object store; any restoration to a serving environment requires a recovery plan for newer writes.

Migration 101 schema-qualifies the `public.imported_photo_people(metadata)` call inside the immutable `public.imported_photo_people_keys(jsonb)` helper. PostgreSQL's dump restoration uses an empty search path while creating the generated `people_keys` column. For a trusted pre-101 backup affected by this issue, retain the original encrypted archive and digest and qualify only that exact helper call in an isolated restoration copy. Verify the resulting data and immutable file hashes. Current releases test direct restoration of a freshly created dump after migration 101.

## Evidence

The original v2.3 rollout and recovery records are historical release evidence. Current release status, checks, measured UX evidence, known unresolved gates and exact backup references belong in the programme progress log.

## Regression coverage transition

The release check runs the current app for its browser and ingestion suites. It retains isolated databases for real provider-independent ingestion, worker recovery, output rendering, account-wide imports and scope-aware receipt retraction. The upgrade test loads the released 096 schema from the immutable v2.3.0 checkout, seeds representative original books and runs the current migration twice. The independent upgrade verifier checks original project IDs, photographic membership and editorial intent, sharing, and retained export records and files.

| Retired historical test paths | Current protection and verification |
|---|---|
| Cohort enrolment, UI rollback and new-book rollback | Latest-only architecture guard, fresh installation, upgraded installation and current shell journeys. Recovery exercises operational pauses and explicit receipt retraction. |
| Live Calendar connection, cutover and retirement | Private exported context imports, owner-only grant and revocation, shared-scope consent, durable receipt history, cancelled and retried work, and upgrade preservation. Drive OAuth reuse remains verified independently. |
| Speculative tag grouping and trip splitting or merging | Protected historical membership recorded during migration, current canonical place-day grouping, retained manual edits, exact scope and Undo, and regular/repeated-place navigation. |
| Standalone location/review queues, historical suggestion flow and old shell | Current place correction, protected choices, ambiguity, direct photo/frame interaction, scoped privacy, owner versus shared access, processing approval, rendering and recovery. |
| Historical UI selector and cohort unit tests | Architecture guard rejects version-specific runtime switches and historical selector functions with negative controls. Browser checks verify the single current product. |
| Mixed historical workspace, board and review fixtures | `evals/wave31.ts` uses current place-day fixture data for browser, keyboard, touch, geometry and axe checks. `evals/ux-hardening.ts` retains cancellation, duplicate action protection, title conflict/recovery, transfer interruption and export retry. `evals/activity-cancellation.ts` retains estimates, focus, cancellation of the chosen photo and batch, and unrelated-job protection. Canonical distance and stale export preview are covered by `memory-order.test.ts` and `evals/v2-batch.ts`. `evals/v2-browser.ts` exercises current board search, filters, selection, cross-place movement and Undo. `evals/v2-2-editing.ts` retains rejected crop recovery and touch persistence. |
| Historical print review, place picker and map journeys | `evals/book-review-followup.ts` opens the actual low-resolution proof occurrence, standouts filter and profile crop. `evals/latest-print-replacement.ts` asserts eligible replacement and rejects stale, foreign, wrong-day and inadequate-resolution choices. Current map fixture assigns individual canonical place-day visits through the real placement command. Existing scoped search, shared access, assessment, OAuth, rendering and map tests remain executable. |

The historical upgrade suite includes a real v2.3.0 renderer export from the immutable release, a repeated forward migration, an isolated actual browser test of the retained PDF, and a focused migration test of previously approved, unapproved and already assessed historical tasks. The container smoke test also verifies that the application runs unprivileged with a writable image-optimisation cache. The deployment's encrypted settings were checked in memory for release selectors without printing values. The Matt overlay had no such encrypted keys.

Historical tests and evidence remain retrievable from immutable release tags. A replacement test demonstrates a current behaviour only when it has run successfully; the coverage labels here describe the intended production path and do not certify an unexecuted check.
