# How 7book curates a memory

7book compares photographs in the context of their memory. The goal is a two-page spread with up to seven distinct images that are worth looking at and tell the story together. A playful expression, unexpected angle or meaningful detail can merit a place even with a lower individual photo rating.

## Place-day books

In v2, selected batches enter a book with their existing effective places. One canonical place on one reliable local capture day becomes one memory. Time gaps, visual similarity, GPS and Calendar provide evidence about the place. A same-day return competes with the earlier photos for diverse picks. Photos without a supported place or day stay in Photos until a later decision. Every eligible place-day gets an interior photo by default, including a single-photo stop. A memory can fill one or more pages.

The v2 placement command retains the original camera metadata and preserves explicit book or library corrections, clears, photo choices and Undo. The current 1–7 target and distinct-shot selection continue to govern automatic picks. Use the evidence-source release gates in the v2 implementation plan before enabling new automatic rules.

## Legacy v1 trips and moments

A trip groups related moments over several days. Each moment can contribute up to seven photos to the book. Capture dates and time gaps establish the timeline. Nearby coordinates, visual embeddings and shared subject tags can connect photos of the same activity. Photos with ambiguous dates or weak evidence can stay in Unsorted for review. A trip title uses the broader locality. A moment uses the confirmed place or a verified venue when available, and keeps a name entered by the owner or editor.

After capture grouping, 7book can turn remaining unreviewed single-photo memories into a recurring theme. A specific tag must appear on at least three different dates. For example, unrelated single photos tagged “gelato” can form a Gelato memory. An outing that already has several photos keeps its own memory. Themes appear alongside the timeline and can contribute one spread each.

Use **Regroup memories** in the timeline to review and apply the current grouping to an existing book. Regrouping preserves photo assignments for reviewed picks, crops, notes, excluded shots, and manually edited memories. Standalone memories and moments can also be moved into a trip through the timeline.

Relevance contributes 73% of the score for each new pick. The memory comparison contributes 85% of relevance and the individual assessment contributes the other 15%. The individual assessment supplies all of relevance while comparisons run. Variety contributes 15% of the pick score, distinct shot types contribute 6%, and capture-time coverage contributes 6%. Within variety, appearance contributes 60%, people from imported metadata contribute 20%, and tags and visible subjects contribute 20% when those signals are available. Appearance fills in for missing details.

New notes can appear beside relevant photos in the book. The preview and export use the same note placement. Earlier private notes are included only after their owner opts in or edits and saves them.

1. 7book prepares a local selection as photos finish processing. It considers individual assessments, near-duplicate stacks, visual similarity, shot types and capture times. A memory stays usable while its comparison runs.
2. For up to 14 eligible photos, Gemini compares the full set on numbered contact sheets. Larger memories use panels of up to seven photos, then a shared final comparison. The panel stage considers up to 42 photos, prioritizing distinct stacks across the memory and retaining more frames when space allows. Other eligible photos can still enter through the local selection.
3. The final pass asks for a strong opening image and complementary shots across the spread. Each comparison is repeated with the photo order reversed. A preference that changes between passes counts as a tie. The final selection combines these votes with local coverage, keeps at most one photo from a stack, and lays out picks chronologically. Manual selections and pins are respected.

Research on photo collections distinguishes the importance of an individual image from its contribution to the group. Coverage and diversity help the selection tell a story, and presenting photos in two orders helps counter position bias in multi-image models. [Event-specific image importance](https://openaccess.thecvf.com/content_cvpr_2016/html/Wang_Event-Specific_Image_Importance_CVPR_2016_paper.html) · [Image collection summarization](https://papers.nips.cc/paper_files/paper/2014/hash/41321d693c015a6a92f55f29c8a76079-Abstract.html) · [Position bias in multi-image models](https://openaccess.thecvf.com/content/CVPR2025/html/Tian_Identifying_and_Mitigating_Position_Bias_of_Multi-image_Vision-Language_Models_CVPR_2025_paper.html)

## Provider work and cost

The existing comparison route handles curation. With the default Gemini 3.1 Flash-Lite override, local panels use low thinking and the final pass uses medium thinking. Each request transmits one or two contact sheets made from thumbnails. An unchanged memory reuses its results. In-flight jobs can resume from completed ballots, and a result for changed membership cannot overwrite the current picks. Hosted deployments count each request against the existing editorial provider budget.

For 2–14 eligible photos, curation takes two requests. A larger memory takes at most 14 successful requests per snapshot and 16 contact-sheet image inputs. At the published Gemini 3.1 Flash-Lite prices, those 16 image inputs cost about $0.0045 at the high-resolution allocation. If every request reached its output and thinking cap, those tokens would add about $0.0492. Prompt tokens, retries, existing photo assessments and story drafts are additional. Actual curation usage depends on the model responses. [Gemini pricing](https://aistudio.google.com/docs/pricing#gemini-3.1-flash-lite) · [Image token allocations](https://aistudio.google.com/docs/media-resolution#token-counts)

## Quality evaluation

Synthetic fixtures cover the selection rules and service integration. To judge editorial quality, capture each owner's favorite shots before showing either spread, then compare the old and new selections blind on the same memories. Track how many favorites appear in the seven, how many distinct moments are represented, how often near-repeats appear together, which spread the owner prefers, and Gemini token usage and latency. Include burst-heavy memories, less technically polished candids, quieter details and memories spanning several activities.

Run `npm run tune:picks -- .local/pick-favorites.json` with the intended database environment. Use a private JSON array of objects containing a `memory` ID and a `favorites` array of photo IDs. The tool first prints the production picks, then lets you try different weights on the same assessments and comparison scores. It previews selected filenames, favourite counts, people and subjects. It uses a read-only database snapshot and makes no model calls. Keep the manifest and output private. Copy chosen weights into the selection constants after evaluating them on separate memories.
