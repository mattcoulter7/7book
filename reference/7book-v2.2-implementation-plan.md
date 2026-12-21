# 7book v2.2  /  A book in ten minutes

**UX overhaul and implementation plan**  ·  Incremental to v2 and v2.1  ·  21 December 2026

> **Design decision** — The first useful thing a customer sees after processing is their book. They can finish it as shown. If an individual picture matters, they can follow it to its page, its visit or every visit to that place, make a change and return to exactly where they were.

**One ordinary path** — Add photos → approve any cost → see the book → make any personal changes → export → download. A ready book has no compulsory tour, configuration, place review, memory review or design step. The service chooses the next useful action. The owner controls money, access, meaning and irreversible changes.

**How to use this plan** — Start with sections 1–3 for the product decisions, sections 4–10 for screen and interaction contracts, then execute tickets 22-00 to 22-10 in §11. §12 contains the acceptance tests and §13 the release decision. Open `7book-v2.2-walkthrough.html` locally in a browser. Try the sample upload through export, then explore **All photos**, **Your places** and **Reports**. Select the bicycle on page 2 of Bayside weekend, follow it to its place, then return to the same frame. Export the square book. In **Size & layout** choose a portrait format, preview the collage and export again. Compare both versions in **Reports → Downloads**. Sample locations, photos, credits and service activity are illustrative. Verify the production experience independently. Use `7book-v2.2-codex-prompt.txt` alongside this plan in the current repository. The repository remains the source of production components and print rules.

## 1. What this release changes

### Evidence and limits

I traced the supplied `codebase.md` snapshot (7book 0.6.20) through the web screens, domain functions and book renderer. I compared it with `7book-v2-implementation-plan.md` and `7book-v2.1-implementation-plan.md`. The current v2.1 checkout, running product, usage data and customer trials were unavailable. Findings below describe **observable code paths in the snapshot**. The impact on customers is a design assessment. A v2.1 change may already have fixed an issue. Check first, preserve working behaviour and add a regression test. The time and quality thresholds are release criteria to validate.

| Carry forward | Change in v2.2 |
|---|---|
| v2 project scope, canonical place + local capture day, manual overrides, no trips, automatic diverse picks, 1–7 target, coverage and frozen exports | Lead with the first usable book. This supersedes the proposed landing on Memories. Keep Photos, Memories and Book in their familiar order. Surface **Places** inside Memories and at each named place. |
| v2 grouped low-confidence decisions, unplaced filter, corrections and Undo | Rank opportunities by what they would add to the book. Offer one in context. Remove any requirement to work a list. Preserve access to every unresolved photo. |
| v2.1 optional imported context, combined evidence, no live Calendar connection, owner and source scope, revision invalidation | Put consent at the file, source management with the upload and the effect in the draft. No source ranking, confidence thresholds or automation controls in customer settings. |
| Current account, collaboration, pricing, photo tools, print controls, renderer and export contracts | Keep functions reachable by intent. Show price, privacy scope and print consequences at the decision. Move operational data behind operator authorisation. Preserve the original rights of each role. |
| Current modern retro identity, touch gestures, gallery, scrubber, thought cloud, proof and motion | Consistent view, select and edit behaviour. Reduce duplicate headings, unexplained icons, control panels and tutorial copy. |

**Five release requirements** — Retain the account photo library, the account place directory, customer reports, automatic multi-photo collages and all existing book formats. None adds a mandatory setup step. Prove each one through T17–T19.

**Out of scope** — A new resolver, changing the price model, a new print vendor or checkout, a generic design canvas, a new social platform, wholesale framework migration and mass conversion of old books. Do not reopen live Calendar work. Never require personal context to make a book.

### The primary experience in four moments

| Customer’s thought | Visible content | Next action | What quietly happens |
|---|---|---|---|
| “I have photos.” | **Make a book** and recent covers. One photo chooser with device, existing library and supported imports. | **Add photos** | Hold a draft intent. Create or reuse one draft only once there is a valid source. Suggest a title later from trustworthy dates or an editable neutral default. |
| “What will this cost?” | New photos, already processed photos, exclusions, quoted maximum or estimate and available balance. Optional context only if detected. | **Approve up to {n} credits** where applicable | Check eligibility and authorisation. Keep the destination and transfer state through payment or provider return. |
| “Is it working?” | A growing strip of their photos, one truthful stage and whether they can leave. | **View book** when available | Process, place, group, pick, check and lay out. Retry recoverable failures. No forced attendance or surprise navigation. |
| “Do I like this?” | The cover and first real spread, title, page navigator, one compact omissions or risk line when relevant. | **Export book**, then **Download PDF** | Recheck this exact draft, freeze it and render. Keep page files, older exports and printing information adjacent. |

**The zero-edit test** — For an authorised, sufficient, trouble-free upload, a customer can receive a complete book without opening Photos, Memories, Places, settings, activity or a single review question. The editing path must be equally strong. A customer who cares about one photo can inspect, change and verify it without leaving their book.

## 2. What the snapshot tells us

Paths below are relative to the supplied repository. Web names refer to `apps/web/app`, book components to `projects/[id]` under it and domain names to `packages/domain`. Severity here is a planning priority. Confirm the live behaviour and apply the repository's actual defect scale before merge.

| ID | Evidence in supplied code | Likely customer failure | Decision and ticket |
|---|---|---|---|
| A01 | `page.tsx`, `BookCollection.tsx`, `actions.ts` and `packages/contracts/index.ts` have “Start with a title”, “Seven photos or fewer”, an ambiguous workspace link and mismatched title validation/error mapping. | Thinks only seven photos can be uploaded, stops to name a book, cannot tell why creation failed. | Lead with photos. Use the shared title limit and display the specific error. Explain seven only at pick limits. 22-02 |
| A02 | `AppShell.tsx` lists seven workspace destinations and repeats current-book links. `HowItWorks.tsx` describes older grouping and options. | Must learn the app's structure before seeing a result. | Three global destinations, one book header and contextual account tools. Audit public pages and emails too. 22-02 |
| A03 | `BookPhotos.tsx` tucks Takeout into ZIP selection and gives an aggregate rejection. `GoogleDriveImport.tsx`, `imports/google/page.tsx`, `google-picker.ts` and `reports/page.tsx` split return, review and “queued” states. | A paid batch seems to have started while it waits for approval in Reports. | Shared import receipt and action at the original destination. Preserve each real approval boundary. 22-03 |
| A04 | `UploadManager.tsx` tracks unfinished uploads. `ActivityList.tsx` shows per-asset events and service throughput. `activity.ts` and `BookPhotos.tsx` limit different lists. | Totals appear to change, old work disappears, unclear whether the tab can close. | Authoritative batch summary before pagination, progress by stage and transfer-specific leave guidance. 22-03 |
| A05 | `PhotoGallery.tsx` has a long “Show” list alongside `PhotoSearch.tsx` filters. Sorting changes grouping. `gallery-layout.ts` groups by lowercased labels. | Loses browsing context or mixes two branches with one name. | One typed query, independent group/sort, stable canonical IDs. 22-04 |
| A06 | `PhotoSearch.tsx` can send ordinary input of three or more characters to worldwide search in `google-place-map.ts`. `personal-places.ts` and `PersonalPlaces.tsx` provide an owner directory and map path with different inclusion rules. | A private search can leave the account. A name can lead to an area instead of this book's visits. | Local scoped search by default. Explicit public lookup only inside the picker. Project place detail independent of pins. 22-04/05 |
| A07 | `PhotoLightbox.tsx` leads with filename/score. Place opens a map, date can open the account library and memory is under Info. `BookPages.tsx` prioritises memory over page. | “Where did you put this one?” requires hunting through multiple spreads. | Link the actual frame, day, place and memory on the primary surface. Reverse navigation is required. 22-05 |
| A08 | `page.tsx` in the project can miss a photo outside the loaded slice. `MemoryEditor.tsx` returns by page number. `MemoryBoard.tsx` and `memory-motion.ts` use different scroll keys. `workspace-client.ts` refresh and debounced edits can overlap. | Back jumps, a deep link is blank or a change disappears during processing. | Authorised object lookup, stable return anchor, draft barrier and revision-aware refresh. 22-01/05 |
| A09 | `account-gallery.ts` can treat a pick in any book as a pick. `photos.ts`, `photo-search.ts` and the gallery have different scopes, result caps and bulk limits. `SimilarityView.tsx` works on a sample. | Wrong results, hidden selection or an incomplete operation looks complete. | Distinct membership, picks and page state. Cursor queries, precise counts and a real all-results operation. 22-04 |
| A10 | A check can mean a temporary selection or a lasting pick. `MemoryEditor.tsx` can save a whole manual set. Gallery removal can enable after an impact lookup fails. `account-gallery.ts` attach undo can reject on unrelated revisions. | One change stops curation, or removal affects more than expected. | Explicit commands, preserve intentional edits, fail closed, scope Undo to affected records. 22-04/06 |
| A11 | `BookPreview.tsx` puts output after numerous settings. `BookCrop.tsx` and page navigation compete for gestures. `packages/book/layout.ts` has multiple warning levels while confirmation is broad. | Must read settings to finish. Swiping may edit a photo. A general warning leaves the problem hidden. | Proof first. Explicit crop mode, same-memory replacements and issue-to-frame links. 22-07 |
| A12 | `books.ts` checks page presence. A cover alone cannot establish interior coverage. `apps/renderer/main.ts` makes files asynchronously. | A plausible preview can omit a visit or be mistaken for a finished file. | Enforce v2 interior coverage and exact preview revision. Separate export request, rendering and verified download. 22-07 |
| A13 | `ShareProject.tsx`, `sharing.ts` and `SharedPhotos.tsx` expose ready attached photos to collaborators, including photos outside the layout and later additions. | “Share book” can reveal private outtakes. | Separate sending a finished copy from inviting a collaborator. Explain actual permissions before sending. 22-08 |

**First verification pass** — On the current branch, record each A-ID as reproduced, already addressed, partly addressed or inapplicable with a route, role, fixture and evidence. Trace each visible action to the server mutation or read it actually performs. Save before recordings for upload, browse, correct, leave/return, proof and export. Prioritise money, access, data loss and wrong printed output before polish.

## 3. Keep the customer's active time under ten minutes

### A proposed time budget

| From first intent through a usable download | Active seconds budget |
|---|---:|
| Start, sign in if needed, choose source and photos | 90 |
| Read and approve a quote, pay if needed, decide on optional context | 60 |
| Reopen after a wait and understand what happened | 20 |
| Check the cover and representative spreads | 120 |
| Resolve one valuable omission or one print problem | 60 |
| Change title, cover or swap one favourite | 60 |
| Request export, return and open the correct download | 40 |
| **Planned total** | **450 seconds / 7 min 30 s** |
| **Headroom for hesitation or recovery** | **150 seconds** |

These are design budgets. Count reading, choosing, typing, provider interactions, confusion, waiting for feedback on a tap, corrections and work across sessions. Start at **Make a book** or the equivalent first action from a batch, before any required sign-in. End when the correct file opens. Record time to accepted export separately. Exclude only verified periods when nothing is actionable during transfer, computation or rendering, and confirmed unrelated time away. If someone browses or corrects during processing, count it. Include time spent acquiring a required source if the product makes it necessary. A prebuilt Takeout export cannot be a prerequisite. Report elapsed time, active time, and waiting by stage separately.

**Product constraints**

- No compulsory decision about clustering, confidence, model, automation, map providers, page design, photo count, grading or which items to inspect. Sensible defaults must produce a valid book.
- No mandatory task per memory, place, file or spread. No repeated approval of an unchanged quote. No confirmation of a healthy automatic choice. Consequential consent remains explicit.
- One prominent next action at a time. A customer can browse anywhere while safe work runs. Do not steal focus, interrupt edits or navigate on a timer.
- **Budget for optional prompts** — No modal prompts on the successful path. At most one inline opportunity on the proof per input revision, expanded only on request. After dismissal, suppress that issue for the same underlying evidence and do not rotate through alternatives on refresh. Keep all underlying editing capabilities.
- When the target is missed, remove the measured cause of delay. Never improve numbers by removing price information, preselecting consent, skipping pages, suppressing risk or excluding people who needed help.

## 4. Where customers go

### 4.1 Navigation and starting states

| Destination | What belongs here | Entry, default and return |
|---|---|---|
| **My books** | Real covers, editable title, a single state such as “Ready”, last meaningful change and overflow for rename, access and archive. Search, recent/title/date sort, Owned/Shared/Archived filters. | First use shows **Make a book** and an example of the outcome without a wizard. Returning users get recent books. A card opens its useful state. An explicit **Resume** reopens the last valid position. Use user activity for recency so workers cannot shuffle cards. |
| **All photos** | Personal library, uploads, reusable photos, batches, access controls, received photos and **Make book from batch**. | Selecting a book in a filter narrows the result, never silently changes the edit scope. Offer **Open in {book}** for a scoped edit. Return to the same query. |
| **Your places** | Owner directory, saved and identified places distinguished, library visits and authorised books. | Never the default destination of a place inside a book. Open a book visit intentionally. Preserve personal aliases and owner-only place naming. |
| **Reports** | Customer usage by period, daily totals, photo counts, credit receipts and export history. | Keep the account and Activity links. From an upload receipt open its photos or the relevant book. From a download open that frozen version. Back restores the report period. |
| **Inside a book** | One compact header with back to My books, editable title, **Photos · Memories · Book**, activity and overflow. No second set of book links. | Respect explicit links first. New book without photos opens Add photos. Pending without a proof opens that batch. First ready open goes to Book. Resume restores the last deliberate location. A failed deep link has a scoped recovery. |
| **Memories** | **By day / By place** switch, search, sort, filters, scrubber. Each memory has one place and date. Place detail can show many days. | By day initially. Remember last view per project. A tap on a named place always opens that place in the current scope. |
| **Book** | Real cover and spreads, page rail, direct edits, contextual print problems, output. | First open makes the first interior spread discoverable beside or directly after the cover. **Contents** opens a thumbnail index by place and day. Keep the bottom action reachable on mobile. |
| **Activity and account** | Batch and export activity, notifications, usage, profile, connected accounts, billing and credits, cancellation, privacy, data deletion, sign out, Help and How it works. | Activity icon remains accessible on every surface. Link to Reports from quotes and account. Archive remains in My books. Preserve old URLs. Hide owner-only controls from other roles. |

Keep the brand as the home link. On a phone, prioritise one compact book bar and the same three labelled tabs, with global destinations in a labelled menu. Avoid two competing bottom bars. A selection bar replaces the ordinary local action row while selecting. On larger screens keep the existing rail and use the workspace width for photos. A modal is reserved for a bounded choice. A place, memory or photo is navigable and can have a real URL even when displayed in a panel.

**Entry precedence** — Authorised explicit object → explicit resume → unresolved required action for this draft → usable current proof → batch in progress → add photos. A required action appears on the active surface if the user followed a valid deep link. A completed background job updates its card. It never yanks a person away from their current screen.

### 4.2 One import receipt for every source

1. **Choose photos.** Use the same chooser for a new book, an existing book and the library. Offer device/files or folders where supported, All photos, connected Google Photos/Drive where enabled, and **Google Takeout**. Support drop, paste where already available, multiple ZIP parts and return from provider authorisation. Show the destination. No required name or style. Deduplicate retries and double taps with one server intent. Existing batches reuse their approved processing.
2. **Understand the selection.** Reserve thumbnail dimensions. Distinguish files sent, actual photos, duplicates, reused originals, paused work, unsupported files and unreadable items. Give grouped reasons and **Retry failed** or **Choose other files**. Detect the wrong destination before spending. One new source added to an existing book must never silently create another book.
3. **Use extra clues only with permission.** For supported personal data, give one short choice such as **Use Calendar and Timeline for this book?** Show detected products, active date range when reliable and purpose. **Use for this book** and **Photos only** are clear choices. Keep Maps activity separately off. Library reuse requires explicit owner choice. For a context-only file offer **Add to {book}** or **Cancel**. Ask for a destination if absent. No empty book, no photo fee, no Calendar connection.
4. **Approve the real amount.** Keep the receipt at the source. Example with dynamic fields — “{new} to process · {reused} already processed” and “You pay for processing, including photos left out of the book.” Show the hosted credit maximum, the available balance and what will wait if credits run out. Explain that credits settle for successful processing. Show an estimate in self-hosted mode and distinguish it from actual spend. Identify paused work, later files that need new approval and any separate output cost if applicable. Preserve the disclosure when photo assessment may send photos to an external service. Label the action with the actual commitment. Keep technical usage data in operations. Retain all required external processing and processor disclosures. Keep required self-hosted cost and approval detail accurate for that mode. Do not introduce a charge or extra approval where none exists.
5. **Process and leave safely.** While a local transfer depends on the client say **Keep this tab open**. Only after server receipt and durable handoff say **You can leave now**. A server-side provider import can have a different safe point. Show **Uploading 64 of 120**, then **Finding places**, **Making your book**, then **View book** as applicable. Show a fraction only with a reliable denominator for that stage. Remaining unplaced images cannot leave progress stuck below 100%.
6. **Return or recover.** My books, Activity, provider callback and any authorised notification target the same batch or proof. A paused transfer shows **Resume upload** and any required file reselection. Retry only the failed part. A provider outage triggers service retries. When intervention is truly needed say what survived and offer the specific recovery. Keep previous usable versions accessible and clearly dated.

**Engineering contract** — The server aggregates by owner, project, batch and job before applying limits. Track source count, bytes if known, files, unique assets, reuse, failure, awaiting approval and terminal states separately. Normalise these once for all surfaces. Lock and validate the current quote key at approval. A changed quote requires fresh approval and explains the delta. Repeated confirmation from two tabs can consume the cost only once. Return from top-up, refresh or cancellation with the intended batch intact. If processing is required for a subset, keep that explicit. Cancellation cannot imply a refund contrary to billing policy. All import adapters must use that same status.

**v2.1 details** — Accept Google Photos media and sidecars, standalone phone Timeline where supported, exported Calendar, reservations and supported Maps, Saved, Maps (your places) and My Maps extracts. Use only the products actually recognised. Timeline settings alone mean no usable visits. List skipped sources without turning the upload into a checklist. An owner can **Add place details** later via Add photos or the upload detail, review products and scope, and **Remove source** with the affected draft count. Show **Book updated** and **See changes** only for meaningful changes. A pending or removed source cannot revive stale decisions. Never expose event text, tracks, contacts, payment data, private labels, model evidence or provider payloads in shared views, print, logs or analytics. Do not regenerate frozen downloads.

## 5. The photo-to-page contract

This is the first vertical slice to build. It exercises scope, data, design, history and automation together.

### 5.1 Where each link leads

| Starting point and likely intention | Put this action here | Destination | Return behaviour |
|---|---|---|---|
| Book page → “Which photo is this?” | Tap the frame once. Outline it and show a short tray with the photo, place, day, **View photo**, **Swap** and **Crop** where supported. | Full photo in this project. Place and day are separate targets. **View memory** opens this visit. | Back restores page, side, zoom, selected frame, rail and focus. No crop starts on tap. |
| Photo → “Where is it in the book?” | Always-visible **Page 8** or **Cover** next to the primary photo details. Mirror the page badge on a gallery tile where space permits. | Exact printed occurrence highlighted. At most one tap from the open photo for a single occurrence. | Back restores the same image and filmstrip. A direct link without an origin falls back to the nearest valid parent. |
| Photo → “When else did we go here?” | Named place beside the date, never hidden in Info. | Book-scoped place detail with each dated memory, count, lead photo and page links. A map is an optional action within the detail. | Back returns to that photo. A page link goes straight to that date's spread. |
| Photo → “What else happened that day?” | Separate **Sat 14 Feb** link. | Day-filtered Photos in this book with visible removable day chip. | Clear removes just the day filter. Back restores the photo. |
| Photo → “Show this visit” | **View memory** beside the page link. | Exact place-day editor, current frame visible in its strip, including non-picks. | Restore search, selected item, row anchor and focus when leaving. |
| Memory → “Where did it print?” | **Pages 6–9** on the card and editor, plus per-photo page badges. | First actual interior frame for a card. A photo link always wins over the memory's first page. Offer all its pages in the rail. | Back to the same expanded card and position. |
| Place → “Find this place in my book” | Page links per visit. A single visit gets a direct page link. | Multiple dates show a compact dated thumbnail list. No arbitrary first match across days. | Keep place, scroll and selected date. |
| Photo in All photos → “Which book?” | **In 2 books** or the single authorised book name. | Entries show cover, title and actual page or **Added · not on a page**. Selecting an entry explicitly enters that project. | Back returns to library results. Exclude all unauthorised books and counts. |
| Book map / contents → “Show me that stop” | Pin or indexed thumbnail. | Scoped place with dated page links, or direct frame for a single unambiguous visit. | Back restores pan/zoom or index position. Pinless places remain available in the list. |

**Photo header examples**

| Effective state | Primary visible path | Secondary choices |
|---|---|---|
| On one interior page | **Page 3** | View memory, Change place, photo details |
| Cover and inside, or several frames | **2 locations in book** | Compact occurrence chooser with Cover and page thumbnails. Preserve the originating occurrence. A panorama links both sides as one spread. |
| Eligible, absent from layout | **Use in book** | Show its memory's slots and effect. Insert if permitted, otherwise choose a photo to replace. |
| Whole visit deliberately omitted | **Restore memory** | Explain the effect before restoring. No silent override. |
| Missing place or local day | **Set place** or **Set date** | Prompt first for the missing prerequisite. Keep the other field. After saving, return to this photo with its new links. |
| Pick saved, layout still updating | **Updating pages…** | Stay in the photo. Never show a guessed page or a failing link. |
| Library only | **Add to book** | Choose existing or new book. Keep the current selection. |
| Read-only or legacy export | Permitted page and detail links | No unavailable edit or library actions. The version label separates a frozen copy from today's draft. |

**Worked example** — Choose **Try 9 sample photos** and approve the simulated cost. Find the Saturday Brighton Beach collage and tap a photo other than the first one. Choose **View photo**, then **Brighton Beach**. Open Sunday's page and go Back through the place and photo to the selected frame. Try **Swap** with a Saturday alternative and undo. Change the book size and locate the same photo again. Follow its current page link even if the page number changed. This is the same flow for a tourist site and a café. A repeated place is one destination with separate dated memories.

### 5.2 Make navigation survive real books

- Build an authorised occurrence index from the same scene used by preview and export. Use `packages/book/types.ts`, actual page numbers, side, role, memory ID, frame asset, bounds and revision. Store a list per asset and per memory. Distinguish interior, cover and spanning frames. Never infer a printed page solely from a pick, ordinal or memory ID. Query by visible IDs in batches. Do not rebuild a whole book per tile.
- Extend existing project routes. Conceptual examples are `?view=photos&photo=A`, `?view=memories&place=P`, `?view=memories&memory=M&photo=A` and `?view=book&page=8&photo=A&side=right`. Adapt to current validators and provide canonical links. Include a stable occurrence reference or role when needed. Use opaque authorised IDs. Keep private terms, coordinates, names and return URLs out of shared links and analytics.
- Use history entries for meaningful opens. Replace transient state for swipes, zoom, typing and focus changes. Scope a return snapshot by account, book, history key and view. Store the ordered query, cursor window, top item and offset, expanded memory, strip offset, selection reference, current asset, page, focus and zoom. Restore after data, virtual rows and images settle. Keep selection and search in scoped session state. Clear on logout or lost access. Browser Back, close and device Back each unwind one level. Escape closes the top layer first. Never manufacture a back loop.
- Load targets directly with authorisation even outside the current page. Resolve current occurrence first, then same asset and role, surviving place-day or nearest valid neighbour. A stale link cannot land silently on an unrelated photo at the old page number. Say **This photo moved to page 12** or **No longer in the book**. A removed or forbidden target gives a neutral in-scope fallback. Keep legacy review, trip, memory, batch and export links safe per v2.
- Commit or persist pending local edits before a transition that depends on them. Reconcile writes with expected versions and operation IDs. On failure keep the user's input with **Retry** and an explicit way to abandon it. Background updates must not recreate a modal, reorder the visible row beneath a finger, clear selection or replace a newer edit. Avoid a full workspace reload every few seconds. Use the existing data cache and targeted invalidation.

## 6. Make browsing and choosing predictable

### 6.1 One interaction grammar

Use one collection toolbar and query model across library, book photos, the reuse picker, memories, places and contextual replacements. Render only relevant capabilities. The default row has an actual search field, **Filter**, **Sort**, the view switch where useful and **Select** where real bulk operations exist. On small screens keep search visible, combine Sort and Group in **View** and open a bottom sheet anchored to the trigger. Put primary completion actions above the safe area. Show the active constraints as removable chips, the correct result count and **Clear filters**. Resetting filters leaves the destination and sort intact.

| Surface | Default and ways to sort | Group, views and filters | Bulk intent |
|---|---|---|---|
| All photos | Recently added. Capture time both directions, upload order, people count and existing assessment ordering in More. | Capture day, upload, book, place, memory in a specific project or flat. Date/range, batch, book, no book, place, people, no date, no place, availability, shared access. | Add to existing/new book, library place/date changes with impact, existing access controls, move to bin. |
| Book photos | Earliest capture first. Latest, recently added, book order, current quality and people sorts. | Day, place, memory, upload, flat. On a page, not on a page, picked, alternatives, standouts, omitted, unplaced, missing date, print issue. Reuse people, date, batch and place filters. | Set place, correct date with preview, exclude from layout, restore, remove from this book, reuse elsewhere if allowed. |
| Memories by day | Book order initially. Also date both directions, place A–Z, size and last changed. | Day/month, place, people, on page, omitted, changed and print issue. Preserve timeline and scrubber where ordering makes them meaningful. | Omit or restore memories with affected pages shown. Scope place changes to their member photos. Reorder only in explicit **Edit order** mode. |
| Memories by place | First appearance in book. Also A–Z, latest visit, most visits, most photos. | List or map. Same search, date, people, included and omitted visits. Show counts of dates and photos. A pinless place is visible in the list. | Select dated visits after opening a place. Never merge similarly named businesses through a bulk rename. |
| Your places | Recent visit, name, visit count or photo count. | Saved, identified, private, by book, dated visits, has map point. Distinguish a saved suggestion with no visit. | Retain supported save, rename and removal actions with scope and impact. No dummy selection mode. |
| My books | Last opened, title, created date. | Owned, shared, archived and current state. Search title and authorised place names. | Keep archive and restore where permitted. Offer bulk only for safe existing actions. |

**Shared rules**

- Search the authorised collection first. Match known place names and aliases, visible text, dates, existing people and image search where supported. A result states what it opens. Selecting **Brighton Beach** narrows to the exact place ID. An area search has a separate **Search this area** action. Only **Search public places** in Set place can query an external venue provider under policy. Never send ordinary library queries, private aliases or personal source records automatically.
- Combine filters across categories with AND and within a category with OR, except explicit existing “everyone” people matching. Keep visibility and role predicates on the server. Sorting cannot reset grouping, clear filters, change a pick or reorder the book. Group order follows the chosen group key. Sort within groups with a stable ID as tiebreaker. Unknown dates remain labelled and last. Global ranking is explicit in the flat view.
- Keep **Map** and **Similar** as optional ways to explore Photos. Pan does not silently remove results. Applying an area adds a named constraint. Show a count and list path for photos without pins. Similarity results state their scope. If limited to a sample, say how many were compared and never offer all-library operations on the sample. Keep technical states such as missing coordinates, assessment present/absent and processing under **More filters** with plain labels.
- One server query produces total, group totals, cursor, facets, capabilities and revision. Resolve membership, place, pick and occurrence from the same project. Library “picked anywhere” is explicitly labelled. A photo in two books is one asset for selection. A cross-book group can show it twice while total unique assets remains correct. Use stable keys for dates, assets, places and memories. Preserve results during fetch and discard stale responses.
- Replace implicit client caps with paged or virtualised results and direct target lookup. Test beyond the snapshot's 20,000-photo windows, 500-item operations, request-size limits and 480-item similarity sample. Use a bounded server-side selection token over a fixed authorised result set with exceptions and expiry. Revalidate before writes. Do not push tens of thousands of IDs to a map, route or command.

### 6.2 Distinguish four things a customer can mean

| Customer intent | Affordance | Persistence and effect |
|---|---|---|
| “I want to do something to these.” | **Select** and a square check with a visible count. | Temporary. Never alters picks, grouping or book pages. |
| “I want this picture in my book.” | **Use in book** or **Keep this photo** on an existing automatic pick. Explicit **Replace** when needed. | Durable preference in this book only. Mark a kept photo with the same pin and label in every view. |
| “Did it make the book?” | **Page 8**, **Cover** or a multi-occurrence link. | Read from rendered frames for this revision. Page status is a destination, never a toggle. |
| “I don't want this printed.” | **Leave out** with Undo. **Remove from book** and **Delete from library** are different actions. | Exclusion preserves the original. Removing detaches it from one project. Deletion shows library-wide impact and recovery rules. |

**Selection behaviour to implement once**

1. In browse mode the photo body opens it. **Select**, a dedicated check target or supported long press enters selection. In selection mode a tile toggles membership. A separate **Preview** action opens the photo without changing selection. Escape closes the top sheet before leaving selection. Keep focus and stable tile geometry.
2. Support additive Shift ranges, group all/partial/none and explicit **Select all {n} results**. Offer touch and keyboard equivalents including start/end range where useful. A group selects its filtered descendants. No hidden off-page selection through an ambiguous “all”.
3. Sort, regroup, zoom, inspect and return preserve selection by ID. If a query hides some, show **12 selected · 3 hidden** with **Show selected** and **Clear hidden**. Show the full count and hidden count again before consequential changes. Scope switches preserve a temporary origin snapshot for Back. They cannot transfer active selections or permissions into another book.
4. Bind all-results snapshots to the original query and revision. Arrivals are outside the selection. Revalidate identities, access, eligibility and impact. On material changes show a refreshed count and ask again. On partial failure name how many succeeded, retain failed selections and offer retry without repeating successful writes.
5. For destructive changes, resolve affected books, visits, pages and recovery rules before enabling confirmation. On lookup failure show **Couldn’t check affected books · Retry**. Reject stale or missing impact server-side from the gallery, photo viewer and shortcuts alike. For reversible edits use a nearby result with **Undo** and accessible history beyond the transient message.

### 6.3 Manual picks and automatic selection

Preserve v2's distinct stacks, quality, variety, people and time diversity. Show the selected photos and **More from this visit**. A singleton is complete. Never show six empty slots or make the seven-photo ceiling a score. Keep comparison, rating, detailed assessments and **Why this photo?** available on request using actual supported reasons.

- Leave fully automatic memories automatic. Keeping one photo pins that asset. Leaving out one suppresses it. Fill the remaining capacity automatically. Preserve legacy fully reviewed sets as such. Do not convert a reviewed set into partial preferences without an explicit change. If the current domain only supports whole-set writes, extend its existing preference model before offering this behaviour.
- In a swap, show candidates from this place-day only, with suitable alternatives prioritised. Enforce this server-side. Audit the old substituteStandout path so a swap can never trigger a place change. A photo from another visit can be opened in its own memory or explicitly corrected through Set place. An explicit replacement updates one slot, marks the new choice and prevents the old one returning unexpectedly. Preserve unrelated pins, order, notes and valid crops. Do not copy a crop blindly onto a different image. Show the new framing, page count and any layout consequence. Honour the one-per-stack rule. At capacity, ask which photo to replace. Allow the supported target to change under **Book settings**.
- Where removing the last pick would hide a visit, use the best eligible alternative. With no alternative, offer **Leave out this memory** with a real impact statement and Undo. A manual choice that becomes unavailable must be explained and recoverable. A change of place never implicitly restores an intentionally omitted photo. Make **Restore** available in the omitted view.

## 7. Let 7book decide when help is useful

### 7.1 One next action, selected by the service

Return a small, permission-checked state from the existing project read model. Include a stage, real counts, current proof revision, primary action with target and reason, optional opportunity and whether leaving is safe. Resolve in the following order for the current intent. Do not hide unrelated access to an earlier completed export. Keep the same decision on cards, activity, proof and return links.

| Order | Condition | 7book does | Customer sees |
|---|---|---|---|
| 1 | Unsafe transfer, expired permission, required quote, insufficient credit, or failed action with no automatic recovery | Retain progress. Choose the actual blocking step. | **Resume upload**, **Reconnect**, **Approve cost**, **Add credits** or **Retry failed files** beside the affected batch. |
| 2 | Pending work that genuinely prevents completion | Retry and resume. Keep a partial preview labelled **Draft** if safe. | Real stage. **View draft** if available. No exception questions while evidence is incomplete. |
| 3 | No eligible interior photo after processing | Identify whether any photo can become eligible, or if all were omitted. | One concrete route such as **Set place for 12 photos**, **Set date**, **Restore a memory** or **Add photos**. Avoid an empty book loop. |
| 4 | Unsaved edits, stale proof, unavailable original, broken coverage, true print block or required warning acceptance | Save, rebuild or repair safe automatic failures first. Never bypass an actual printing policy. | **See change**, **Fix page 8**, **Choose another photo** or targeted acceptance only where permitted. Next unresolved blocker follows automatically. |
| 5 | Export of this revision is running, complete, failed or expired | Keep exact snapshot identity. Reuse a matching job. | **Making your files**, **Download PDF**, **Retry export** or a truthful replacement path. If draft changed, distinguish **Previous download** from **Export changes**. |
| 6 | Current proof is valid and has no matching export | Choose at most one meaningful voluntary improvement. Summarise omissions once. | **Export book** stays primary. A small **Add this visit?** card may sit below the proof. No review queue blocks export. |

Each action has a destination, a success state and a cancel/back path. Avoid a disabled primary button with no explanation. If a collaborator cannot resolve a block, show only the permitted status and owner-dependent explanation. Never ask them to spend credits or reveal source details.

### 7.2 How to choose the one optional question

Reuse v2.1's **combined** assessment, including conflicting evidence and eligibility. Do not build another scorer in React. Rank only actionable, coherent groups after evidence settles. First prefer recovering an otherwise missing visit, then a meaningful gap in an existing visit, then improving a weak spread. Break ties by strength of support, useful affected photo count, low effort and stable ID. A large ambiguous group must never outrank a well-supported coherent one solely because it is large. Omit no-candidate, explicitly cleared, dismissed, impossible, conflicted, already represented low-value or still-processing cases from the prompt. Keep manual correction reachable everywhere.

> **Was this Garden Café?**  
> Sun 15 Feb · 4 photos  
> [three representative thumbnails]  
> **Use Garden Café**   **Choose another**   **Skip**

Offer a concise reason only on demand. Show all affected photos and allow deselection. **Skip** leaves them alone. **Choose another** uses the standard picker. A rejected venue does not surface as a new question through another source. Reopen a suppressed question only for materially new relevant evidence or direct owner action. A count such as **12 photos have no place and won’t print** opens filtered Photos. Count unique exclusions once even when a date is missing too. Keep explicit omissions separate from ordinary unpicked alternatives. No alerts for the thousands of photos intentionally left out by curation.

**Example decision** — A book has 300 unplaced walking photos, 18 café photos supported jointly by time, a sign and permitted context, and four uncertain shots that could recover a missed garden visit. If the café passes v2.1 policy it appears automatically. The walking photos stay accessible with no fabricated stop. Only the garden group might justify a question. If the user ignores it, they can still export the complete eligible book.

### 7.3 One place command, every entry point

| Gesture or command | Preview and effect |
|---|---|
| Tap a place name | Navigate to its dated visits. Use a separate **Change place** command to edit. |
| Change place on one photo or selected photos | Search this book, owner places when allowed, explicit public lookup or name a private place without coordinates. Show branch, district and map when available. Keep raw GPS and local date. Confirm scope for library defaults and show affected books. |
| Drag within a memory | Change order only when supported. In a sorted collection enter **Edit order** first. A drag cannot silently change browse sorting or pick state. |
| Drag across memories or use **Set place** | Preview the destination venue and the source day. Moving a Sunday photo onto a Saturday café creates or joins **Café · Sunday**. A multi-day selection previews each resulting day or a count with details. Same place is a no-op. |
| Rename a caption, correct a memory's place or change a date | Caption edits affect text alone. Place correction applies to the displayed membership snapshot and previews merges. Date correction is separate, preserves local time semantics, never invents a clock and previews day changes. A date range without an exact day cannot create a memory. |
| Clear a place / restore automatic assignment | Intentional clear remains unplaced across reruns. Restore re-enables normal evaluation for that specific edit. Do not expose global automation settings. |
| Undo after processing | Reverse the affected decision using its operation token. Recompute derived membership and pages from current state. Do not roll back unrelated automatic improvements or overwrite later human edits. Surface actual conflicts with a direct path to the affected photo. |

Keep pointer preview, neighbour displacement, auto-scroll, cancellation, keyboard alternatives and touch targets. On success, update the source and destination, counts, visible frames, memory cards and page links from one committed revision. Where a source card disappears keep focus on a surviving neighbour and offer **View new memory**. Preserve corrections, captions, pinned choices, explicit exclusions and crops through merge/split according to v2. Handle a true conflict explicitly. No manual regroup action.

## 8. Make the book the editor

### 8.1 Proof, personalisation and page movement

- **At rest** show the editable book title, real cover or current spread, page position, previous/next, **Contents**, **Book settings** and the appropriate completion action. Display the page count and format once. Avoid a mandatory settings column. A first-time hint can be as short as **Tap a photo to change it** and disappears after use. No welcome carousel.
- **On a phone** fit one readable page at a time, with an easy whole-spread view and both sides of a panorama reachable. Keep the selected side and page number in sync. Swipe to turn when at rest, pan only when zoomed, and never interpret an edit drag as a page turn. Keyboard arrows and labelled buttons are equivalent. Zoom must not trap the user.
- **On a desktop** keep facing pages and their binding visible. Use the current page animation with a reduced-motion alternative. Put the contextual tray beside or directly below the selected content. Avoid controls printed over the image. Keep inline title, caption and note edits autosaved. **Undo** restores text, frame and order changes as supported.
- **Cover** offers **Change cover**, recommended alternatives and **People on cover** where permitted. If no image includes everyone, say so and offer another choice. Preserve a deliberate cover. A cover choice must not imply album-wide people filtering or shared access.
- **Swap** starts with the selected frame and a visual shortlist of same-visit alternatives. One choice previews the change. If an immediate reversible swap is safe, apply it and show Undo. For a pinned choice, meaningful reflow or extra impact, preview it before commitment. If there is no alternative, omit Swap and offer the applicable edit or **View memory**.
- **Crop** begins only after choosing Crop. Show the actual print boundary, safe area, gutter and quality effect. Provide focal-point repositioning, reset, Cancel and Done. Keep Fit and Fill book-wide where the renderer supports them only at that scope. Viewer zoom is for inspection. Offer frame-specific zoom or fit only if the current renderer persists those overrides, recomputes PPI, synchronises panorama halves and reproduces them exactly in the export. Keep image rotation and original edits distinct from a frame-specific crop. Cancelling restores the prior page exactly. Test landscape, portrait, odd aspect ratios and spanning frames.
- **Book settings** keeps existing size families and legacy size, photo target 1–7, default framing, cover, map and places, closing page, page ordering and relevant layout controls. Put the PDF size limit in **Download options**, with its effect on PDF quality and page files. Preview material page-count, crop and warning changes. Never drop locked edits to meet a setting. Do not ask the customer to choose an algorithm.

### 8.2 Automatic collages and book sizes

**A customer can accept a book with collages as generated, or change a single photo on one page.** No template picker or layout decisions are required.

1. **Compose each visit automatically.** Reuse `packages/book/layout.ts`, particularly `layoutMemory` and `collage`, and the current print scene. Arrange compatible picks from the same place and local day together. Keep deliberate choices and give stronger images room where the ratios permit. Respect binding, gutters, caption and note space, focal points, resolution and crop limits. Preserve single photos, feature pages and panoramic spreads. When a collage would compromise the photos, use fewer frames and continue on a fresh page. Never borrow from another visit or drop a pick to fill a grid.
2. **Keep the two counts distinct.** The 1–7 target governs distinct photos per memory. In the supplied renderer, the collage maximum is three frames on pages with a short edge below 425 points and four otherwise. Use the real renderer's constraints. Seven picks can span several pages. Keep Fit and Fill, including uncropped full-image Fit and bounded Fill.
3. **Make every frame reachable.** Use `Page.frames` and the actual scene geometry from `packages/book/types.ts`. Tap, focus or choose a frame by its thumbnail to see the same View photo, View memory, Crop and Swap actions as a single image. Outline only the selected frame. Support a non-drag option for small frames. Let the owner switch the positions of two photos in the same collage without changing which photos were chosen. Route links and print warnings to the exact occurrence. Keep neighbouring photos, notes and valid crops when an edit changes geometry. Reflow as needed, retain the selected asset, update every page reference and support Undo.
4. **Retain the catalogue under Book settings → Book size.** Use `packages/book/formats.ts` as the source. The snapshot includes eight metric formats, three inch formats, portrait and landscape A4 and A5, and legacy 10 × 8 inches. Display dimensions, units and orientation. Preserve the book’s saved format on open. Changing size regenerates the layout at the new physical dimensions, including the cover, margins, captions, map, collages and print warnings. Show page-count changes and affected crops. Allow cancellation or Undo. Keep the previous export immutable.
5. **Publish the proof the customer saw.** Book preview, contents, page links, per-frame PPI checks, PDF and page images must use one revision of the scene. Reuse `packages/book/PrintPage.tsx` and `apps/renderer/main.ts`. Check physical PDF size and raster dimensions against the selected format and output resolution. A stale preview must never authorise a different export.

### 8.3 Print and export are part of the experience

| Situation | Action at the problem | Release rule |
|---|---|---|
| A known eligible memory has no interior frame | Repair automatic selection and rebuild once. If unresolved offer **See missing visit** with its photos. | Block an incomplete export. A cover, map pin, story, blank page or listing never substitutes for interior coverage. |
| Photo might look soft | **Page 8 may look soft** opens that exact frame. Offer a sharper alternative, safer crop or **Keep anyway** only when permitted. Show PPI in Details. | Reuse the current renderer and server policy. Preserve the snapshot's distinctions below 150, 150–199 and 200–299 PPI if still applicable. Group related warnings and bind any required consent to the exact preview. |
| Missing source, stale preview or pending edit | Retry safe work first, then **Replace photo**, **Reconnect** or **View updated book**. Show what changed. | Revalidate expected revision, cover, preview hash, dimensions, asset availability, layout and unresolved mandatory checks server-side. No stale acceptance after a changed proof. |
| Normal proof, some unplaced photos | One accurate omission link near Export. | Allow export with all eligible visits. Distinguish unresolved, deliberately omitted, unusable and ordinary unpicked assets. |
| Export requested | **Making your files** and safe-leave status. Link from Activity. Repeated taps resume one job. | Freeze the exact scene, artwork, transforms, membership and originals under existing snapshot rules. Draft changes must not alter the job. |
| Files ready | **Download PDF** and **Print files**. Include page image ZIP, all pages ZIP and individual PDF/PNG where available. State size, version and availability. | Verify file publication, permissions and actual open/download. Say **Arrange printing separately**. Keep printer advice and relevant size warnings in context. Avoid claims of an order or guaranteed printer compatibility. |
| Failure, expiry or a new revision | Retry a recoverable job using the same frozen version. A file-size issue goes to its setting. If unrecoverable show what can be exported now. | Keep previous successful files accessible per policy. Never label an old file as the updated book. No duplicated charge, no silent reduction in quality. |

Use one independently computed set of expected place-day keys. Compare it to the actual frame-bearing interior pages for eligible members. Verify one or more frames per included key, at most seven distinct shots, no unplaced interiors, no accidental duplicates from stacks, separate visits on separate pages and explicit exclusions only. Before finishing, test the downloaded file against the preview for page order, crops, text, map, binding and cover.

## 9. Protect trust and keep advanced features findable

### 9.1 Split the two meanings of sharing

**Send a finished copy** belongs with the completed version. Offer the existing authorised PDF download and, only where supported, deliberate system file sharing of that finished PDF. Explain that a sent copy cannot be revoked. This action never creates project access. Do not introduce public links or an unenforced viewer mode. If a future pages-only hosted link is added, it needs its own server-enforced immutable scope and revocation tests.

**Invite to book** belongs under the project's access menu. In the supplied code, project access can expose ready attached previews including outtakes and future additions. Show the exact effect for the chosen role before granting it, for example **Includes photos left out of the book and photos added later**. Show recipient and effective permissions. Use the correct lookup hint for the current hosting mode, including verified email where required. Support role change and revoke. Review existing grants without silently changing them.

**Share selected photos** stays with the photo selection. Keep received photos, their real reuse rights and revocation separate. A shared viewer never gets private Takeout evidence, private directory labels, activity history, unrelated book links, originals or newly expanded edit rights merely because the owner has them. Check every read, thumbnail, occurrence, export and write server-side. Purge scoped caches after access changes.

### 9.2 Parity register for the long tail

At 22-00 create a route-and-command inventory. For each capability record its old and new entry, effective role, empty and error path, keyboard/touch path, return destination and proving test. A hidden feature without a reliable entry is a lost feature.

| Customer task | Destination and preservation requirement |
|---|---|
| Fix a sideways picture, read a note, compare similar photos, see details | Photo viewer → Edit / Info / Similar. Preserve original, restored rotation, history, filename, exact metadata where authorised, ratings and notes. Make error recovery local. |
| Inspect an automatic choice or find a standout | Memory → More from this visit or Book → Swap. Keep supported comparison tools and assessment detail optional. |
| Move photos between projects or reuse an upload | Library batch and selection actions, plus Add photos in destination. Preserve de-duplication, source scope, access checks, Undo and any cost boundaries. |
| Restore a removed photo or archived book | Library → Recently removed and My books → Archived. State retention and permanent deletion impact. Restore to the correct account and show any remaining project consequences. |
| Understand a charge or plan | Account → Billing and credits / Reports. Link from receipt. Preserve approved ledger, limits, purchase history, checkout return, cancellation and support paths. Preserve customer reports and existing /reports links. Keep periods, custom dates, daily figures, upload receipts, processed photo counts, assessments and credits or actual versus estimated costs as applicable. Keep internal performance diagnostics in operations. |
| Manage access and data | Book → Manage access, photo → Sharing, account → Connected accounts / Privacy and data. Keep independent Drive/Photos connections, export and deletion. Link to scoped context removal from upload details. |
| Find help, a notification or an interrupted operation | Activity links to current item. Keep notifications, preferences, help, onboarding, public information, legal pages, error pages and deep links consistent with active features. No instructions about trips or syncing Calendar in current-book help. |
| Operate the service | Provider choices, confidence, retries, model costs, token charts, scoring weights, propagation and job diagnostics remain service responsibilities. Preserve necessary administrator tools behind real authorisation. Never hide required pricing or personal-data controls here. |

## 10. Modern retro, with less reading

### Design system changes

Keep the repository's approved type and colour tokens. The snapshot pairs Titan One for brand moments with DM Sans for controls and reading. Use paper `#fff8ee`, cream `#fffcf7` and plum `#272238` as a quiet base. Coral `#ff795f` signals the main action with dark ink. Butter, mint, lilac and aqua can support selection, grouping and moments of success. Check every pairing. Give a selection a shape and label as well as colour. Keep the chunky offset shadows for tactile actions. Let photos and paper occupy most of the canvas.

| Shared element | Rule | Verify |
|---|---|---|
| Shell and page identity | One title, one navigation level per scope, one strongest next action. Use a small spacing scale such as 4/8/12/16/24/32 px. | No repeated title, competing primary buttons or second current-book menu. |
| Photo tile and album card | Reserve aspect ratio. Main body opens, check selects, page badge locates. Separate hit areas. A memory shows a lead image, place, date, count and relevant page link. | No layout shift when selecting. Single-photo days stay compact. Same-named places retain branch context. |
| Controls | Use existing outlined buttons and press feedback. Aim for 44 px hit targets, visible focus, no hover-only features. Give unfamiliar and consequential actions verbs. | Keyboard, touch, mouse, screen reader, high zoom and narrow reflow paths. One name per icon. |
| Contextual tools | Desktop side panel or anchored menu, mobile sheet with safe-area controls. No nested stacks of modals. Keep a clear exit and restore focus. | Focus is trapped only for true modals. Input keyboard never hides the primary action. |
| Motion and status | Preserve expanding memory cards, moving neighbours, page turn and restrained thought cloud. Use existing timing tokens. Interrupt cleanly. Replace movement under reduced motion. | Responsive during drag and network activity. Announce outcomes once. Progress never depends on animation or colour. |
| Empty, slow, offline or failed | Distinguish no data, no matches, permission denied and failed load. Keep last good content with its actual status. | Local retry or clear filters. No fake percentages, empty-state flash, lost text or duplicate requests. |

**Copy budget** — Default to a short verb and object, one sentence for a fix, one line of useful metadata per card and no prose explaining obvious controls. Reserve longer copy for consent, price, deletion and real print consequences. Keep names meaningful, support pluralisation, local dates, long translations and zoom. Reveal full names on detail. Never abbreviate away a distinguishing branch or amount.

| Replace or avoid | Use in context |
|---|---|
| “Open workspace” | **View book** or **Resume upload** |
| “Seven photos or fewer” at creation | **Add photos**. At the limit use **Choose a photo to replace**. |
| “Needs a date or place” | **No place** and **No date** as independent filters |
| “Top picks” as proof of publication | **Picked** for curation and **On a page** for actual placement |
| “N files could not be added” alone | **3 files couldn't open** · **See files** · **Retry** |
| “Confirm all suggestions” | **Use Garden Café** · **Choose another** · **Skip** |
| “Manual review required” | **Page 8 may look soft** · **See page** |
| “Share book” | **Send a copy** or **Invite to book** |
| “Something went wrong” | **Your photos are safe. Retry the export.** Only when the saved state is verified. |

**Implementation pattern** — Compose small shared pieces into the current React screens. Reuse existing styling, routing, query cache, virtualisation, upload manager, drag kit and renderer. Share one collection controller, photo tile, occurrence link, place picker, selection bar, save/undo status and next-action presenter. Keep feature-specific behaviour in their domain owners. Avoid a single generic component that reimplements every view.


## 11. Implementation backlog and dependencies

Treat these as independently verifiable changes on the current branch. Create or resume a separate `docs/7book-v2.2-progress.md` with baseline commit, owner, dependencies, checks, evidence links and next action per ticket. Preserve existing plans, work in progress, migrations, data and flags. The referenced names locate code in the supplied snapshot. Use their real successors.

| Ticket | Depends on | Implement in this order | Exit evidence |
|---|---|---|---|
| **22-00 · Baseline** | Actual checkout | Inspect repo instructions and v2/v2.1 progress. Merge the supplied AGENTS.md design process into the current repository without overwriting unrelated instructions. Check A01–A13. Record current URL, role, visible actions and return paths for every screen. Seed representative data. Measure current start-to-file and task failures. Add first failing tests for confirmed defects. | Baseline recordings, feature register, explicit gaps, links to existing passing tests and failing reproductions. No assumption that 21-01 to 21-07 shipped. |
| **22-01 · Shared state** | 00 | Extend current project reads, gallery contracts, scene and command/version helpers. Define scope, permissions, occurrence index, query contract, next-action state, save barrier, return snapshots and affected-object Undo. Derive from existing records. Add indices only after query measurement. | T03–T06, T10–T11 domain and authorisation tests. Version changes cannot overwrite pending edits. |
| **22-02 · Start and shell** | 00, action contract from 01 | Update `AppShell`, `BookCollection`, home, project route, help, entry errors and title validation. Add reusable tokens and control states. Implement contextual resume, old-link handling and role navigation. | T01, T02, T15. No orphaned account function, duplicate title or duplicate draft. |
| **22-03 · Upload to draft** | 01–02, actual v2.1 import hooks | Unify `UploadManager`, `BookPhotos`, provider callbacks, `UploadBatchProgress`, `ActivityList` and approval surfaces with domain aggregation. Add context receipt and source controls. Keep report links functional. | T01–T03, T13. Price matches server, restart and late-source changes safe. |
| **22-04 · Browse and select** | 01–02 | Consolidate `PhotoGallery`, `PhotoSearch`, `PhotoMap`, `SimilarityView`, `gallery-layout` and gallery domain queries. Ship filters, selection snapshots and safe impact checks across All photos, Your places, reuse and project contexts. | T05–T08, T19. Large selections are complete, authorised and recoverable. |
| **22-05 · Locate any photo** | 01–02, shared query interface | Connect `PhotoLightbox`, project route, `PersonalPlaces`, `MemoryBoard`, `MemoryEditor`, `BookPages` and contents. Ship **collage frame → photo → place → another visit’s page → Back** first, then all link permutations. | T04–T06. Direct URL, keyboard, touch, stale revision and history round trips on real rendered scenes. |
| **22-06 · Corrections and curation** | 04–05, v2 place and selection commands | Rank an optional intervention using settled v2.1 data. Reuse `PlacePicker`, board motion and editor. Implement cross-day previews, exclusions, selective pinning, swap preference, autosave, durable Undo and explicit order. | T03, T08–T11. No extra questions, lost edits or duplicate memories. |
| **22-07 · Proof to files** | 05–06 | Recompose `BookPreview`, `BookPages`, `BookCrop`, `StandoutPhotos` and export list. Implement §8.2 automatic collages, exact frame controls and full format reflow. Integrate coverage, print warnings, real scene revision, publish state and downloads. | T01, T04, T11–T13, T17–T18. Zero-edit and deliberate edit paths both end in verified files. |
| **22-08 · Trust and parity** | 00, 02. Complete with 07 | Correct project invitation scope, photo access, copies, reports, archive and ancillary surfaces. Separate operator diagnostics. Migrate old entry points. Apply tests to payloads as well as controls. | T02, T06, T08, T14–T15, T19. Every old capability accounted for. No accidental access. |
| **22-09 · Cross-device finish** | All affected slices | Apply §10 to real content. Tune movement, focus, zoom, empty/error states and query performance. Update current UX standards, regression registry, public copy and testing fixtures. | T01–T19. Actual screenshots, traces, keyboard and assistive tech review with fixes. |
| **22-10 · Prove and release** | 09 | Run comparative usability trials, recheck automation, pricing, privacy and print parity, rehearse feature rollback and obtain required review. Prepare a staged rollout report. | §13 scorecard, blockers, verified rollback and decision. Separate implementation complete from release approval. |

**Sequencing** — Start high-risk disclosure and deletion fixes at 00. Do not wait for the reskin. Build 01 and 02 around a real proof, then prove 05 early alongside import work using separate file ownership. Converge on 04 and 06 before finalising 07. Test every slice before moving on. Coordinate shared files with active v2.1 work. If a dependency is unfinished, keep its integration flagged, document the missing contract and continue independent work. Never stand up another placement writer, resolver, approval ledger or book renderer.

**Change discipline** — Reuse the project's flags and schema patterns. Keep route adapters reversible. Any required migration is additive, uses the current migration head and has a compatibility test. Do not edit applied SQL or translate reviewed choices to automatic ones. Keep stale links readable, viewer capabilities server-enforced and the previous supported UX available during rollout. Update `AGENTS.md` and `docs/ux` only as appropriate to the real branch. Preserve accessibility, billing, privacy, editing and print protections while removing any lingering manual-acceptance or trip assumptions for v2 books.

## 12. Acceptance suite

Use isolated fixtures with known clocks, ownership, policy and file contents. Test both a clean first-run account and a returning owner. The walkthrough illustrates the customer journey. Run acceptance checks against the actual app, its services and exported files.

| ID | Scenario | Observable pass condition |
|---|---|---|
| **T01** | First book, ordinary photos only, successful zero-edit path | Make a book without naming it first. Approve only the actual cost. See proof, export and open the correct file without any review, settings or editor. Verify every eligible visit independently. |
| **T02** | Interrupted upload, Drive/Photos return, partial failure, two tabs, insufficient balance and changed quote | Remains in the right destination. Reliable denominator, accurate safe-leave state, no false “queued”, lost approval, duplicate charge, second book or repeated completed upload. |
| **T03** | v2's 39 photos including two museum visits Saturday, one Sunday, café and three walking photos | Initially 36 placed, 3 unplaced, 3 memories, 2 places. Every eligible memory prints. Place the walking group at the café, undo, then move one Sunday museum photo onto Saturday's café. Sunday café appears as a fourth memory. Check date, counts, focus, orders and pages after reload. |
| **T04** | Portrait in a secondary collage frame, same venue on another day. Also one cover plus interior reuse, spanning image, repeated memory across spreads and pinless place | Exact page/side correct in both directions. Place shows both days. Back restores original frame, zoom, focus, expansion, filter and strip. One direct action locates an unambiguous page. |
| **T05** | Search beyond first page, duplicate place names, deep link outside 20k slice, stale memory merge, refresh during edit | Correct asset and branch in scope. Old link follows valid successor or helpful fallback. No arbitrary page, cross-project jump, lost edit or blank result. |
| **T06** | Two books share one asset. Picked in A, omitted in B. Another user has access only to B. Search private terms, use map area, then public lookup. | No false page or pick in B, leakage of A or implicit external query. Explicit authorised public lookup works. Counts and filters match every surface. |
| **T07** | At least 20,001 photos. Select a day, a range spanning virtual rows and all 501+ matches except two. Re-sort, filter, preview and inject a new upload. | Exact unique counts including hidden selection. Fixed membership across arrivals. No request truncation, silent subset or selection crossing books. Retry only failures. |
| **T08** | Failed removal-impact query, concurrent edit, archive, photo move to bin, restore, legitimate Undo after an unrelated automatic revision | Destructive action unavailable until server impact is current. Clear affected scope and recovery. No unintended loss. Later human edits protected. |
| **T09** | Clean high-confidence batch, one valuable ambiguous group, many unsupported groups, explicit clear, outage, skip and later context | Zero required prompts on the valid path. At most one voluntary card. Skip stays skipped on refresh. No prompting for an outage. Group deselection is honoured. Unplaced photos always reachable. |
| **T10** | Pin one of seven, same-stack swap, manual set, omit last eligible shot, immediate navigation during debounced save, connection loss | Only intended picks change. Remainder can still improve. Valid crops and manual text persist. No duplicate stack. Failed edit is recoverable. Final state survives reload. |
| **T11** | Missing eligible interior, cover only, empty book, long captions, one through seven picks, mixed ratios, panorama, sizes, stale export, low PPI | Correct automatic repair or targeted block. Every permitted warning decision binds to this proof. Actual file matches layout, crop, map, captions and dimensions. An unplaced remainder alone cannot block. |
| **T12** | Export twice, close browser, fail worker, retry, change draft, hit PDF limit, open earlier snapshot | One job per intended request. Correct retry identity, previous version intact, no bad download link. Open PDF, ZIP and individual page outputs. |
| **T13** | Mixed/split Takeout, Timeline settings only, calendar export, context-only addition/removal, duplicate import and stale worker | No unrelated imports, billable context, live Calendar request, invented visit or evidence disclosure. Only affected draft changes. A manual choice and old download survive. Test corroborating clues together and apart. |
| **T14** | Copy versus collaboration, outtakes, future uploads, received files, role downgrade and revocation | Copy has only the authorised finished content. Invitation discloses the actual scope. No private source, unrelated book, inaccessible thumbnail or forbidden mutation via direct request. |
| **T15** | All legacy and secondary paths including archive, reports, help, billing, sign out, account deletion and notification return | Every capability in the register has an intentional entry and recovery. No missing accessible names, dead help steps, stale trip controls or unexpected new permissions. |
| **T16** | Blank, sparse, dense, offline, long names, 320 px reflow, zoom, reduced motion, touch drag/cancel, keyboard-only task and screen reader | Controls and content stay reachable without overlap. Focus returns correctly. No layout shift on selection. Equivalent non-drag action. Motion evidence includes intermediate state and persisted result. |
| **T17** | Automatic collages, same venue on two days, 1–7 picks, mixed aspect ratios, Fit and Fill | A suitable multi-photo fixture produces a collage without manual setup. No overlapping frames, missing picks or mixed visits. Verify single-page and panorama alternatives. Select a secondary frame by touch and keyboard. Open, crop, swap and undo it. Check its neighbours, print warnings, exact return and persisted state after reload. |
| **T18** | All supported formats and a saved legacy book | Enumerate the current format catalogue. Switch a collage between square, portrait and landscape. Verify page count, frame identity, crop, captions, gutter, PPI and actual PDF and image dimensions. Undo restores the previous layout. Old links locate the right asset or explain its absence. The first export remains byte-identical. |
| **T19** | Library photos, library places and reporting across two books | From All photos reuse an already processed asset. From Your places follow a dated visit to the right book and return to the filtered directory. Check a saved place without a visit and a private alias. Reconcile a reporting period with its upload receipts and ledger. Reuse, layout edits and size changes incur no duplicate assessment charge. Verify another account cannot see these records. |

**Repository evidence** — Extend `packages/book/layout.test.ts`, `evals/photobook-formats.ts`, `evals/photobook-render.ts` and the actual browser journey for T17–T18. Include a negative test where distinct frames on one page incorrectly open the first photo. Run the current package manager's actual typecheck, test, build and applicable proof, integration and browser commands. Use current `docs/ux/ACCEPTANCE.md`, `REVIEW-TEMPLATE.md`, `REGRESSIONS.md`, `PATTERNS.md`, `integration/playwright/FIXTURE-CONTRACT.md` and geometry helpers. Check Chromium at 390×844, 768×1024, 1024×768, 1440×900 and 1920×1080, representative Firefox and WebKit, real touch where available, keyboard-only, 320 CSS px equivalent and reduced motion. Include decoded images, loaded fonts, resizing, virtual scroll and live asynchronous transitions. Use synthetic data and restricted artifacts.

Capture baseline and changed screens, in-motion drag/expansion, committed state, actual exported pages and network/permission assertions. Inspect the output. Exercise negative controls for geometry, counts, motion, names and keyboard. Verify one real, authorised ingestion-to-file against isolated services. Record simulations separately. An independent reviewer should repeat the main journey. Never refresh approved visual baselines to clear a failure.

## 13. How to decide whether it worked

### Trial design

1. **Before development** record the same tasks on the current branch. Use consenting first-time, non-technical participants with a mix of phones and computers. Pilot with five to eight people to find large failures. Do not teach 7book's labels. Observe first clicks, backtracks, wrong assumptions, surprise and requests for help.
2. **Main task** — “Make a book with these photos that you’d be happy to send to print. Show me the finished file.” Stop the primary timer here. Afterwards ask what was paid for, which visits are included, what was left out and whether the file has been printed. Have an independent reviewer check the result against known places and photos.
3. **Findability tasks, measured separately** — “Find the picture of the person in the blue top in the book.” “Show me our other day at this beach.” “Change just one photo on this collage, then put it back.” “Make this book landscape and show me what changed.” “Find this photo in another book.” “Show me which upload used credits.” “Fix the date on this picture.” “Send a copy without sharing the other photos.” “Show me what will happen if you delete it.” Test both directions from photo and page. Record wrong taps and whether Back returns to the expected position.
4. **Release sample** — Proposed minimum 30 fresh, uncoached first runs per principal device class before broad release, plus a monitored pilot for stronger estimates. Balance ordinary photo-only, missing GPS, dense venues, revisits, supported mixed exports, payment and interrupted sessions. Include accessible input users and realistic large libraries. Report sample counts, uncertainty, median, p90, p95 and worst observed results by cohort. Small studies can reveal flaws but cannot establish a universal guarantee.
5. **Count fairly** — Use observed active time as the primary measure. Record timestamped task events with permission. Do not subtract silent reading or thinking with an arbitrary inactivity timer. Mark abandonment, blocked runs and coaching as failures in the all-starts measure. Show time distributions for completers separately. Report the actual share of all starts finished under 600 active seconds and inspect every overrun, including optional customisation during the main task.

### Proposed launch scorecard

| Measure | Gate |
|---|---|
| Under ten active minutes | Aim for every ordinary run. Require at least 95% of all ordinary starts per primary device class to finish unaided in **less than 600 active seconds** and a median at or below 450 seconds. Investigate every miss. A repeated product-caused overrun blocks expansion. Publish exceptional cohorts alongside this result. |
| Findability | ≥90% unaided success per secondary task. One action from open photo to unambiguous page. Any recurrent wrong-book or lost-position behaviour needs correction. |
| Trust | No observed duplicate charge, unintended disclosure, silent deletion or misleading processing state. Every study participant must understand cost and sharing scope before confirming. Fix any misunderstanding and repeat the relevant test. |
| Book quality | 100% of eligible place-days on interior pages, verified collage and size parity between proof and files, no unplaced interior frames, no missing manual edits, no mutated frozen output. Monitor opt-outs, fixes after export and explicit quality feedback. |
| Automation | Preserve the v2/v2.1 independent precision and coverage goals, including the proposed ≥99% exact-venue precision and ≥90% reduction in placement decisions vs v1 at comparable coverage. Verify real labels, accuracy by GPS availability, whole-group errors and abstentions. No quality gain claimed from fewer visible questions alone. |
| Responsiveness | Proposed p95 local visual feedback within 100 ms for tap/selection, warm scoped navigation to useful content within 1 s on the agreed reference devices. Measure cold start, memory use, background refresh, upload-to-proof and proof-to-file separately. No progress fabrication. |
| Release integrity | No unresolved P0/P1, P2 fixed or explicitly waived under repo policy. Required automated checks, actual reviewed browser evidence, authorised integration smoke, accessibility checks and rollback rehearsal recorded. Unverified gates stay pending. |

**Measurement with privacy** — Record only the necessary coarse events such as creation started, chooser returned, quote shown/accepted, safe handoff, proof seen, occurrence opened, offer skipped, correction saved, export accepted, file opened where observable, failure class and retry. Use short-lived pseudonymous sessions, durations and coarse size bands. Do not collect raw filenames, search strings, identities, photos, captions, event text, GPS or Takeout contents. A download request alone cannot prove the file opened. Use observed trials for that outcome.

**Rollout** — Compare old and new read models without writes on isolated fixtures. Enable internally, then for a small owner cohort, then expand only after the scorecard and independent review. Keep a book on one experience through a session. Roll back the affected UI or query change on access, charging, stale export, missing coverage, lost manual edits or repeated time failures. Preserve added data, consent, locks, snapshots and server protections. Never roll back to an unsafe disclosure or weakened validation. Report implementation status, remaining evidence and deployment approval separately.

**Definition of done** — A first-time owner can provide photos, understand the cost, receive a good book and obtain a usable file inside the measured budget. The same owner can also answer “Where is this picture?”, “What else did we do here?” and “Can I change just this one?” without learning how 7book works internally.

