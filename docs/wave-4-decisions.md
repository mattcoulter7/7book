# Wave 4 implementation and launch decisions

10 December 2026 · Australia/Sydney

| Decision | Status |
|---|---|
| One-time AUD Stripe top-ups at 15 cents per photo credit | Owner decision supersedes the recurring plans and monthly allowances in the original brief. A credit is spent once after successful new photo processing. Cached reuse and cancellations before settlement cost zero credits |
| Purchased credits carry forward while the account remains open | Implemented. Existing balances and history remain intact. Historic lots keep their existing terms. Photo names are copied into spend entries so those entries survive photo removal or purge |
| Checkout pack size | One configured price per deployment. The sandbox pack is 100 credits for A$15. Publish an approved pack size and total price before live sales |
| Original-photo quota | Configurable single hosted limit with a 20 GiB development default and separate file-size and staging bounds. Benchmark before publication |
| Capture time | Camera metadata takes priority. When an offset is absent, derive it from the photo location where possible. Incomplete or ambiguous captures remain eligible for manual date and place correction. Existing memory assignments stay in place |
| Page options | Existing books retain cover and closing pages by default. Each option is independent. Automatic cover ranks the selected photos by assessment score |
| 90-day reversible deactivation | Implemented with active historical obligations, unused purchased balances, and pending payments protected. Destructive inactivity jobs remain gated |
| Library recovery and statutory deletion | Existing 30-day photo recovery remains available. Book purge, account erasure and backup retention require operational verification and owner-approved policy |
| Taxes, legal identity, target countries, support, retention and refunds | Owner and adviser decisions pending |
| Stripe, auth broker, email and Google Picker | Stripe sandbox catalog and planner verified. App-to-Stripe sandbox payments, broker Google/Microsoft login, delivery domain and actual Picker consent remain external verification gates |

## Isolated hosted evaluation

1. Use a dedicated Postgres database and a separate local environment file. Set `SEVEN_DEPLOYMENT_MODE=hosted`, `APP_ORIGIN` and a test `BETTER_AUTH_SECRET`. Read [.env.example](../.env.example) for names. On Windows the existing isolated evaluation database is `wave4_ux`.
2. Run `npm ci`, migrations, the web app, worker and renderer with the same isolated environment. Configure the image service, Kafka and private storage. Set positive hosted analysis and editorial budgets to allow their provider jobs.
3. Supply the sandbox Stripe API key and webhook signing secret to the application from a secret store. Use the sandbox account ID and [sandbox price](stripe-integration-plan.md). Set `STRIPE_PACK_APPROVED=1` for evaluation, `STRIPE_PACK_CREDITS=100` and the exact checkout terms version. The expected pack total is derived from the fixed 15-cent credit price.
4. Use an isolated SMTP destination. Check in-app and email delivery, then verify your sending domain and feedback handling before inviting customers.
5. Run `node --env-file=.local/wave4.env --import tsx evals/wave4.ts`. Set `IMAGE_SERVICE_URL` for real image preparation and `VERIFY_WAVE4_RENDERER=1` when the renderer is running.

## Public release blockers

Publish versioned, adviser-approved terms, privacy, billing/refunds, acceptable use, retention, AI, subprocessor and cookie policies. The [review drafts](policies/wave-4-drafts.md) are internal. Publication reads one approved UTF-8 text file per route slug from `HOSTED_POLICY_DIRECTORY`. Set the terms version accepted at Checkout to the published version. Confirm the operator and support addresses, taxes and allowed markets. Review the Stripe account and verify signed sandbox webhooks through the application before enabling live payment. [ACCC consumer guarantees](https://www.accc.gov.au/consumers/buying-products-and-services/consumer-rights-and-guarantees) · [OAIC Australian Privacy Principles](https://www.oaic.gov.au/privacy/australian-privacy-principles)

Verify the Google Picker OAuth app, registered HTTPS callback, dedicated encryption key, approved privacy copy and local model execution before enabling it. Verify resolution, metadata and consent with the approved Google test app. [Google Photos Picker session guide](https://developers.google.com/photos/picker/guides/sessions)

Create an isolated backup and verify restore before any destructive rollout. Dry-run retention on the release population, send required notice, and verify account closure, data deletion and disputes with the operator. Document the incident response, data rights, vendors and operations owners.
