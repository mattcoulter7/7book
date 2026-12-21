# Place-day rollout and conversion

> Historical rollout record for this release. For current deployment and operational controls see [latest-only operations](latest-only-operations.md). Runtime flags and cohort commands described here have been retired. This record retains its original evidence and limitations.

The version gate is per book. Migrations 069 onward are additive and leave v1 projects, originals, sharing grants and snapshots intact. Fresh v2 books can be enabled for internal accounts by enrolling a fixture or authorised cohort owner:

- `node --import tsx scripts/v2-place-day.ts enroll <owner-uuid>`
- `node --import tsx scripts/v2-place-day.ts unenroll <owner-uuid>`

The first stage is known-place and shadow resolution. Set `SEVEN_V2_AUTOMATIC=0` and the worker records what each experimental rule would place. Global new books are controlled by `SEVEN_V2_NEW_BOOKS=1` only after the small-cohort gate. Enable individual measured rules with `SEVEN_V2_PLACE_RULES` (comma-separated `gps-sign`, `calendar-sign`, `variant`, `bracket`, `continuity`) and `SEVEN_V2_AUTOMATIC=1`. The defaults leave automatic writes disabled. Additional public and regional retrieval use `SEVEN_V2_PUBLIC_LOOKUP=1` and `SEVEN_V2_SPATIAL_LOOKUP=1`. Selective vision requires both `SEVEN_V2_SELECTIVE_VISION=1` and explicit authorised owner entries in `service_setting.v2_vision_owners`, along with an existing hosted assessment approval and available provider budget.

Measure each rule separately on a labelled held-out set split by outing or owner. Record correct assignments, wrong group sizes, unresolved photos, venue precision, coverage, distinct decisions per 1,000 photos, elapsed time, provider calls and actual spending. The 99% precision and 90% workload targets have no measured release result yet. Review privacy, historical print fidelity, access controls and Undo at each step. Use the real provider terms and attribution before enabling licensed data. Keep Overture sources and licences in the extract and OSM polygons in their separate table. Google-only identifiers retain their live display policy. Reference [Overture data and attribution](https://docs.overturemaps.org/attribution/), [OSM copyright](https://www.openstreetmap.org/copyright), [Google Places policies](https://developers.google.com/maps/documentation/places/web-service/policies).

## Regional extract

Build with DuckDB 1.4.3 and its Spatial extension. Install Spatial and HTTPFS during the image build or on the dedicated public-data builder. The builder consumes a versioned GeoParquet release with ID, names, taxonomy/categories, source records, point and bounds. Optionally attach a separately sourced OSM public-site polygon extract of the documented schema.

`python scripts/build_place_index.py --source <GeoParquet URI> --output <public-index-directory> --region <region> --version <release> --bounds <west> <south> <east> <north>`

The JSON manifest switches atomically after the database is built and validated. The previous index file remains available for fallback. Mount the directory read-only in the image service via `PLACE_INDEX_DIRECTORY`. The application must never write personal data to that directory. Missing regions use the approved fallback and absent providers leave uncertain photos available for manual placement.

## Conversion and rollback

Run against an explicitly authorised database. The inventory and report include owner-private information and must remain restricted. Only use a copied or isolated database for rehearsal.

1. `node --import tsx scripts/v2-place-day.ts dry-run <owner-uuid> <v1-project-uuid>` records the proposed keys, unplaced assets and editing conflicts with no provider calls.
2. `node --import tsx scripts/v2-place-day.ts prepare <owner-uuid> <v1-project-uuid>` creates or resumes the separate hidden draft at the source revision. Its asset links reuse originals and omit new sharing grants.
3. `node --import tsx scripts/v2-place-day.ts advance <owner-uuid> <conversion-uuid>` commits a bounded chunk and stores the cursor. Repeat while state is `copying`. The report retains source inventory and conflict details. A changed source revision requires a new draft. Preview and review the draft directly before activation.
4. `node --import tsx scripts/v2-place-day.ts audit <owner-uuid> <draft-uuid>` compares effective placements against memory memberships. `repair` invokes the same projection service for mismatches. Check rendered interior pages, original and draft access rights, and frozen historical downloads. `activate` with the conversion ID verifies the source revision, coverage, sharing and conflict state before making the draft available in My books.
5. For a conversion with competing editorial choices, `review <owner-uuid> <conversion-uuid>` returns the draft revision and report hash. Open the preview and review the preserved original inventory. Resolve unavailable or conflicting picks before using `acknowledge <owner-uuid> <conversion-uuid> <draft-revision> <report-hash>`. This records review of that specific draft and report, retaining the original conflicts for audit. Activation requires a new acknowledgement if the reviewed draft changes.
6. `node --import tsx scripts/v2-place-day.ts disable-automatic` disables automatic commits, including a worker result being gathered. `disable-new-books` sends new books through the legacy pipeline while preserving existing place-day books. Stop further cohort enrolment. `rollback-change <owner-uuid> <change-uuid>` uses guarded, scoped placement history. `rollback <owner-uuid> <conversion-uuid>` archives the converted copy with the original intact. Manual placement, projections and export remain available.

The v1 consumers and schemas remain during the compatibility window. Retire them only after all original books and access/export behavior have been checked, production accuracy and workload gates are measured, and the prior versions are no longer required. Never re-enable v1 grouping against a v2 book.

## Isolated verification

The known-place, conversion and spatial fixtures use `evals/v2-batch.ts`, `evals/v2-conversion.ts` and `python -m evals.v2-spatial`. `evals/v2-resolution.ts`, `evals/v2-scale.ts`, `evals/v2-legacy-baseline.ts` and `evals/v2-rollout.ts` exercise scoped evidence, scale and compatibility. The actual upload, worker, renderer and browser tests use `evals/v2-ingest.ts`, `evals/v2-batch.ts --render`, `evals/v2-browser.ts` and `evals/v2-browser-actions.ts`. `evals/v2-vision.ts` uses a deterministic HTTP fixture to exercise the optional adapter. The live service cohort and production rollout remain pending.
