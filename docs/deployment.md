# Publish and deploy 7book

## Publish from GitHub

1. Create `7book-app`, `7book-renderer` and `7book-image` under your Docker Hub user or organization. Set each repository's visibility for the intended audience. A server that pulls private images needs its own read-only credential. [Docker Hub repositories](https://docs.docker.com/docker-hub/repos/create/)
2. Under the GitHub repo's **Settings → Secrets and variables → Actions**, add `DOCKERHUB_USERNAME` as a repository variable and `DOCKERHUB_TOKEN` as a repository secret. Use a Docker Hub access token with read/write permission for the three repositories. If their namespace differs from the login username, set the Actions variable `DOCKERHUB_NAMESPACE`. [Docker Hub access tokens](https://docs.docker.com/security/access-tokens/)
3. Merge the workflows, then publish a GitHub release from that revision with a tag such as `v0.1.0`. Wait for **Docker images** to pass. The job summary lists the published images. Draft releases, tag pushes and pull requests leave Docker Hub untouched. [GitHub release events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#release)

The release reruns the application build, type checks, unit tests and browser suite. It builds and smoke-tests the three `linux/amd64` images before publishing them under the exact release tag. A prerelease such as `v0.1.0-rc.1` publishes its versioned images. The current stable GitHub release also updates `latest` after all three versioned pushes succeed.

## Pull on the server

In the server repo, use the Compose files and mounted configuration from the matching 7book release. Keep the existing project name, private `.env`, volumes and host routing on upgrades. If you maintain your own Compose definitions, use these image references and retain each service's command and dependencies.

For a fresh 7book installation from a checkout, run `docker compose -f compose.yml run --rm --no-deps configure` to create the private `.env`. Set `APP_ORIGIN`, `AUTH_ORIGIN` and `AUTH_ISSUER` to match your HTTPS routing and OIDC issuer. After startup, use the release Compose files with `run --rm --no-deps ops npm run ops -- enroll-owner` to create the first owner's invitation.

| Services | Docker Hub image |
| --- | --- |
| `web`, `worker`, `migrate`, `ops` | `<namespace>/7book-app:<tag>` |
| `renderer` | `<namespace>/7book-renderer:<tag>` |
| `image` | `<namespace>/7book-image:<tag>` |

The included override uses Docker Compose's `!reset` merge tag to remove local builds. Set `DOCKERHUB_NAMESPACE` and `SEVEN_IMAGE_TAG` in the server's `.env`. Pin the same release tag for every service so a later release arrives as a coordinated upgrade. Use `latest` if you want to follow the stable channel on the next pull. [Compose merge rules](https://docs.docker.com/reference/compose-file/merge/#reset-value)

```sh
docker compose -f compose.yml -f compose.release.yml pull

# One-time download on a fresh embeddings volume. The image service runs it offline afterward.
docker compose -f compose.yml -f compose.release.yml run --rm --no-deps \
  -e HF_HUB_OFFLINE=0 image python services/image/download.py

# Stop the writing background services before applying a new app version.
docker compose -f compose.yml -f compose.release.yml stop worker renderer
docker compose -f compose.yml -f compose.release.yml up -d --no-build --wait --wait-timeout 600
```

The `migrate` service applies database migrations before the new app processes start. Back up an existing installation before upgrading. Rolling back the images uses the previous `SEVEN_IMAGE_TAG`. Use a compatible database schema or restore a matching backup when a release requires it. Keep your existing HTTPS reverse proxy and restrict database, broker, image and LiteLLM endpoints to private networks.

Photo GPS coordinates can resolve to named venues through a private Nominatim-compatible geocoder. Set `MAP_REVERSE_GEOCODER_URL` to its full `/reverse` endpoint in both the web and worker environments. The place picker uses the same service’s `/search` endpoint for businesses and landmarks. Use an instance you operate or a private service authorized to handle these coordinates. With the bundled map data, search covers the named places in that data and owners can apply a place name and pin manually. [Reverse geocoding](https://nominatim.org/release-docs/latest/api/Reverse/) · [Place search](https://nominatim.org/release-docs/latest/api/Search/)

Photo area search uses the geocoder’s geographic boundary when available. Owners can also search the visible map or a distance around a pin. Visual search runs entirely on the image service. It encodes the query with the same pinned SigLIP2 checkpoint used for existing photo vectors, so existing embeddings can be searched without reprocessing them. The model download service fetches the tokenizer along with the weights. [SigLIP2 text and image features](https://huggingface.co/docs/transformers/v4.57.3/model_doc/siglip2)

For Google Maps in the interactive place picker, enable billing, Maps JavaScript API, Places API (New), and Geocoding API in Google Cloud. Create a browser key with website restrictions for your exact installation origin and API restrictions for those three services. Set `GOOGLE_MAPS_BROWSER_KEY` on the web service. The key is sent to signed-in browsers by design. Photo review uses Places text search for visible names, Nearby Search for camera pins and reverse geocoding for addresses. It uses the same browser key. Confirmed Google matches store the Place ID and retain any existing camera coordinates. Print exports use independently available place names, including confirmed names transcribed from the photos. [Browser key restrictions](https://developers.google.com/maps/documentation/javascript/get-api-key) · [Places policies](https://developers.google.com/maps/documentation/places/web-service/policies) · [Google Maps service terms](https://cloud.google.com/maps-platform/terms/maps-service-terms)

## Enable Google Calendar

Enable the Calendar API, configure the OAuth consent screen and request the `calendar.events.owned.readonly` scope. Create a web OAuth client for 7book and register the full `${APP_ORIGIN}/api/calendar/google/callback` redirect URI. The callback uses the existing signed-in 7book session, including Authentik for self-hosted installations. A previously verified Google project may need scope verification if it has yet to approve this Calendar scope. Publish the required privacy disclosure before offering the connection publicly. [Calendar scopes](https://developers.google.com/workspace/calendar/api/auth) · [OAuth web setup](https://developers.google.com/identity/protocols/oauth2/web-server) · [Changes to a verified app](https://support.google.com/cloud/answer/13464018) · [Workspace user data policy](https://developers.google.com/workspace/workspace-api-user-data-developer-policy)

An external OAuth project in Testing issues Calendar refresh tokens that expire after seven days. Use the appropriate production publishing state for a long-lived connection. When enabled, 7book publishes the integration's data handling at `/legal/privacy` and incorporates Google Maps terms at `/legal/terms`. [OAuth refresh token expiration](https://developers.google.com/identity/protocols/oauth2#expiration) · [Maps JavaScript policies](https://developers.google.com/maps/documentation/javascript/policies)

Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_CALENDAR_ENCRYPTION_KEY` (existing Calendar-specific OAuth variables also work) in the private web and worker environments. Generate the encryption key with `openssl rand -base64 32` and retain it on subsequent upgrades. Users connect from **Connected accounts** and authorize read-only access to their primary calendar. A private place geocoder adds more verified business and landmark matches. The feature uses timed events, skips ambiguous dates, and keeps plausible scene matches available for review until there is evidence for an exact venue.

A dedicated OAuth project lets 7book revoke the grant at Google when a user disconnects. If the OAuth project also serves other apps, set `GOOGLE_CALENDAR_SHARED_PROJECT=1` on web and worker. This removes 7book’s saved credentials and derived matches locally and leaves the shared Google grant available to the other apps. Google’s revocation endpoint invalidates tokens across OAuth clients in the project. [Google OAuth revocation](https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke)

## Hosted Gemini on a lightweight server

Add `-f compose.gemini.yml` after the other files when deploying with Gemini. Set `GEMINI_API_KEY` in the server's private environment. Only LiteLLM receives the key. `GEMINI_MODEL` optionally overrides `gemini-3.1-flash-lite`. Use a model ID that supports image inputs and structured output. The override puts all four AI tasks on that model, enables the existing external-processing disclosure, and disables Google Photos Picker through the app's existing privacy setting. The local Ollama profile can stay off. If your deployment already has an Ollama container running and no longer needs it, stop it after switching. [Gemini 3.1 Flash-Lite](https://aistudio.google.com/docs/models/gemini-3.1-flash-lite)

Use Gemini's free tier with synthetic fixtures on an isolated instance. Google's unpaid terms bar personal, sensitive and confidential data. For real personal photos or story notes, use a billing-enabled Gemini API project under Google's paid data terms, with the required privacy disclosures and authorization in place. Google quotas apply to the source project and can delay jobs during bulk uploads. Keep `VISION_CONCURRENCY=1` as a starting point. [Gemini API terms](https://ai.google.dev/gemini-api/terms) · [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing) · [Gemini rate limits](https://ai.google.dev/gemini-api/docs/rate-limits)

Gemini replaces Ollama for photo assessments, [memory curation](photo-curation.md), stories and context suggestions. The image service still makes derivatives and runs the pinned SigLIP2 embedding model on CPU. The renderer still uses Chromium, so leave RAM for PDF exports along with the database, broker and other services.

## Switching the model on an existing installation

Point the four 7book aliases at the new model in LiteLLM, then set `ASSESSMENT_ROUTE_VERSION` and `COMPARISON_ROUTE_VERSION` on the web and worker services to match. With GPT-6.2 Sol, use `gpt-6.2-sol` for both settings. Keep the provider credential in LiteLLM's private environment. Verify each alias with synthetic inputs before sending library photos through it.

Set `ASSESSMENT_COMPATIBLE_ROUTE_VERSIONS` and `COMPARISON_COMPATIBLE_ROUTE_VERSIONS` to the previous route identifiers to retain compatible results during the change. The app prefers new scores and comparisons when available. Older ratings require the same image data, and older comparisons require the same photos and pick count. Pause the worker while changing the proxy and refresh the web and worker settings together so jobs are attributed to the correct model.

## Setup verification

| Scenario | Result |
| --- | --- |
| Build and local deployment | Typecheck, 16 unit tests, production Next build and actionlint passed. Docker Buildx built all three `linux/amd64` images. Compose 2.35.1 applied migrations in an isolated database, served the home page and reported the image service healthy. The renderer produced a Chromium PDF and imported its Python PDF dependencies. |
| Release policy | Simulated stable, prerelease, older-release retry and failed image push. `latest` advanced only for the current stable release after three successful versioned pushes. |
| External processing | The shipped LiteLLM config loaded all four aliases. The real proxy routed synthetic requests to a Gemini protocol fixture, including a validated photo assessment and a simulated 429. Compose rejected a missing key and scoped the fixture key to LiteLLM. |
| Privacy disclosure | Browser screenshots with synthetic data under `.local/deployment-evidence/` were inspected. The existing Activity disclosure appeared in external mode at five Chromium widths from 390 to 1920 px, in Firefox at 1440 px and in WebKit at 390 px. It survived reload and was absent in local mode. Overlay geometry, touch, keyboard and a targeted axe check passed. No visual baseline needed updating. |

Live verification is **BLOCKED** pending the first credentialed GitHub release and a live Gemini key. Docker Hub authentication and publishing, real Gemini output quality and quota, and server capacity are pending. The local checks were self-reviewed.

## Google Drive imports

Enable the Google Drive API and Google Picker API in the same Google Cloud project as the other integrations. Use one web OAuth client in `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` for Drive, Calendar and Google Photos (when approved). Register the public 7book origin under Authorized JavaScript origins and register the enabled callback URLs: `/api/drive/google/callback`, `/api/calendar/google/callback` and `/api/imports/google/callback`. Legacy Calendar credentials can also be reused by Drive; existing per-integration credentials remain supported. Keep existing encryption keys, including `GOOGLE_CALENDAR_ENCRYPTION_KEY`. Drive derives its own key from that key unless `GOOGLE_DRIVE_ENCRYPTION_KEY` is supplied.

Reuse `GOOGLE_MAPS_BROWSER_KEY` from the same project. Enable the Google Picker API and Google Drive API in its API restrictions, alongside the Maps APIs you already use. Under website restrictions include the 7book origin with `/*` and `https://docs.google.com/*`, which hosts the Picker iframe. Without the latter Google may display an invalid developer key error. A separate legacy `GOOGLE_DRIVE_PICKER_KEY` is also supported for deployments with separate keys. Confirm that the Picker app ID is the project number of the OAuth client; override the inferred number via `GOOGLE_DRIVE_PROJECT_NUMBER` if needed. See [Google Picker web setup](https://developers.google.com/workspace/drive/picker/guides/web-picker). Hosted deployments also require an approved privacy policy covering the integration and `GOOGLE_DRIVE_APPROVED=1`.

The Add photos menu offers Google Drive when configured. The picker grants access to the selected files, including Takeout ZIPs saved to Drive. 7book transfers the files server-side and waits for processing approval.

## Geoapify place lookups

Create a free Geoapify project and set `GEOAPIFY_API_KEY` in the server environment for both the web app and the worker. Select `MAP_PLACE_PROVIDER=geoapify` to disable Google Places calls, including legacy Google place-ID lookups. The optional Google Maps browser key still controls the map basemap. Previously saved names and coordinates remain available. A Google-only ID may need to be looked up again by name or camera coordinates.

`GEOAPIFY_DAILY_LIMIT` defaults to 2,500 and accepts 1–3,000. The app shares one budget across web and worker instances, resets it at midnight UTC, and keeps lookup results for 180 days and saves generated place suggestions in the database. The counter covers this 7book database. Use a dedicated key/project so other apps do not consume its quota. Reaching the limit leaves existing saved places and cached lookups available. A pin search looks for nearby venues first and can use one reverse lookup when no named venue is available. See [Geoapify pricing](https://www.geoapify.com/pricing/) for plan limits and attribution.
