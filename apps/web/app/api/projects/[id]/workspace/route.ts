import { z } from "zod";
import { BookError, bookTitle, id, revision } from "@7book/contracts";
import { requireAccount, requireOrigin } from "@7book/domain/auth";
import { bookAction, editBook,readBookSizePreview } from "@7book/domain/books";
import {isBookSize,type BookSize} from "@7book/book/formats";
import { editLibrary, libraryAction, readLibrary } from "@7book/domain/library";
import { assignPhotos, editMemory, editMemorySchema, readMemory, readReplacement, replacePrintPhoto, substituteStandout } from "@7book/domain/memories";
import { retryPhoto } from "@7book/domain/photo-analysis";
import { getProject, renameBook } from "@7book/domain/projects";
import { editStory, regenerateNames, storyAction } from "@7book/domain/stories";
import { checkStoryFit } from "@7book/book/layout";
import { boardAction, editBoard } from "@7book/domain/board";
import { editableProjectOwner, editSharing, sharingAction } from "@7book/domain/sharing";
import { pool } from "@7book/db";
import { decidePhotoReview, photoReview, reviewDecision, reviewKey, suggestionTypes, suggestionPreference, saveSuggestionPreference } from "@7book/domain/photo-review";
import { latestVenueChange, saveVenueDecisions, venueDecisions, venuePairs } from "@7book/domain/memory-venues";
import { changePhotoPlacement, placementAction, requirePlacementVersion } from "@7book/domain/photo-placement";
import { decidePlaceGroup, groupPlaceAction } from "@7book/domain/place-questions";

type Context = { params: Promise<{ id: string }> };
const operation = z.discriminatedUnion("type", [
  z.object({ type: z.literal("placement"), input: placementAction }),
  z.object({ type: z.literal("placeGroup"), input: groupPlaceAction }),
  z.object({ type: z.literal("sharing"), input: sharingAction }),
  z.object({ type: z.literal("board"), input: boardAction }),
  z.object({ type: z.literal("assign"), input: z.unknown() }),
  z.object({ type: z.literal("memory"), memory: id, input: editMemorySchema }),
  z.object({ type: z.literal("story"), memory: id, input: storyAction }),
  z.object({ type: z.literal("storyBatch"), memories: z.union([z.literal("all"), z.array(id).min(1).max(1000)]) }),
  z.object({ type: z.literal("book"), input: bookAction }),
  z.object({ type: z.literal("renameBook"), title: bookTitle, previous: z.string().max(400) }),
  z.object({ type: z.literal("library"), input: libraryAction }),
  z.object({ type: z.literal("analysis"), asset: id, mode: z.enum(["retry", "rate"]) }),
  z.object({ type: z.literal("suggestionPreference"), input: suggestionPreference }),
  z.object({ type: z.literal("review"), input: reviewDecision }),
  z.object({ type: z.literal("venues"), input: venueDecisions }),
  z.object({ type: z.literal("standout"), input: z.object({ revision, asset: id, memory: id, replace: id }) }),
  z.object({ type: z.literal("replacePhoto"), input: z.object({ revision, transfer: id, asset: id }) }),
  z.object({ type: z.literal("textFit"), memory: id, input: z.object({
    title: z.string().max(1120), description: z.string().max(9600), location: z.string().max(1600),
    start: z.iso.date().nullable(), end: z.iso.date().nullable(), picks: z.number().int().min(0).max(7),
  }) }),
]);

function failure(error: unknown) {
  if (error instanceof BookError) return Response.json({ code: error.code, message: error.message }, { status: error.status });
  if (error instanceof z.ZodError || error instanceof SyntaxError) {
    return Response.json({ code: "INVALID_INPUT", message: "Check the values you entered and try again." }, { status: 400 });
  }
  throw error;
}

export async function GET(request: Request, { params }: Context) {
  try {
    const user = await requireAccount(request.headers);
    const project = id.parse((await params).id);
    const own = await getProject(user.id, project);
    const query = new URL(request.url).searchParams;
    if(query.has("sizePreview")){
      if(!own&&!await editableProjectOwner(pool,user.id,project))throw new BookError("BOOK_NOT_FOUND","Book not found.",404);
      const size=z.custom<BookSize>(isBookSize).parse(query.get("sizePreview"));
      const expected=z.coerce.number().int().positive().parse(query.get("revision"));
      const asset=id.optional().parse(query.get("asset")??undefined);
      return Response.json(await readBookSizePreview(user.id,project,size,expected,asset,!own),{headers:{"cache-control":"private, no-store"}});
    }
    if (query.has("status")) {
      if (!own && !await editableProjectOwner(pool, user.id, project)) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
      const { rows: [status] } = await pool.query(`SELECT p.revision,EXISTS(SELECT 1 FROM export_job e WHERE e.project=p.id AND e.state IN ('pending','running')) AS exporting
        FROM project p WHERE p.id=$1`, [project]);
      return Response.json(status, { headers: { "cache-control": "private, no-store" } });
    }
    if (query.has("venues")) {
      if (!own) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
      if (own.pipeline_version === 2) return Response.json({ pairs: [] }, { headers: { "cache-control": "private, no-store" } });
      const [pairs, change] = await Promise.all([venuePairs(pool, project), latestVenueChange(user.id, project)]);
      return Response.json({ pairs, undo: change?.id, merged: change?.merged }, { headers: { "cache-control": "private, no-store" } });
    }
    if (query.has("replacement")) {
      if (!own) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
      return Response.json(await readReplacement(user.id, id.parse(query.get("replacement"))), { headers: { "cache-control": "private, no-store" } });
    }
    if (query.has("review")) {
      if (own?.pipeline_version === 2) {
        if (query.has("count")) return Response.json({ suggestions: 0 });
        throw new BookError("BOOK_VERSION", "Open your photos or memories to change a place.", 409);
      }
      const after = id.optional().parse(query.get("after") ?? undefined);
      const prefer = id.optional().parse(query.get("prefer") ?? undefined);
      const preferKey = reviewKey.optional().parse(query.get("preferKey") ?? undefined);
      const focus = id.optional().parse(query.get("focus") ?? undefined);
      const result = await photoReview(user.id, project, after, prefer, preferKey, focus, query.has("onlyPicked"), query.has("placeFirst"), query.has("print"), z.enum(suggestionTypes).optional().parse(query.get("suggestion") ?? undefined));
      return Response.json(query.has("count") ? { suggestions: result.suggestions } : result, { headers: { "cache-control": "private, no-store" } });
    }
    const memory = query.get("memory");
    if (memory) {
      const result = await readMemory(user.id, project, id.parse(memory), !own);
      if (!result) throw new BookError("MEMORY_NOT_FOUND", "Memory not found.", 404);
      return Response.json(result, { headers: { "cache-control": "private, no-store" } });
    }
    if (!own) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
    return Response.json(await readLibrary(user.id, project, id.optional().parse(query.get("after") ?? undefined)),
      { headers: { "cache-control": "private, no-store" } });
  } catch (error) { return failure(error); }
}

export async function POST(request: Request, { params }: Context) {
  try {
    requireOrigin(request);
    const user = await requireAccount(request.headers);
    const project = id.parse((await params).id);
    if (Number(request.headers.get("content-length")) > 64_000) throw new BookError("REQUEST_SIZE", "The edit is too large.", 413);
    const reader = request.body?.getReader();
    if (!reader) throw new BookError("REQUEST_BODY", "Enter an edit.");
    const decoder = new TextDecoder();
    let bytes = 0;
    let json = "";
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > 64_000) { await reader.cancel(); throw new BookError("REQUEST_SIZE", "The edit is too large.", 413); }
      json += decoder.decode(chunk.value, { stream: true });
    }
    const data = operation.parse(JSON.parse(json + decoder.decode()));
    if (data.type === "placement") {
      requirePlacementVersion(project, data.input);
      return Response.json(await changePhotoPlacement(user.id, project, data.input));
    }
    if (data.type === "placeGroup") return Response.json(await decidePlaceGroup(user.id, project, data.input));
    if (data.type === "renameBook") return Response.json(await renameBook(user.id, project, data.previous, data.title));
    if (data.type === "replacePhoto") {
      await replacePrintPhoto(user.id, project, data.input);
      return Response.json({ saved: true });
    }
    if (data.type === "standout") {
      await substituteStandout(user.id, project, data.input);
      return Response.json({ saved: true });
    }
    if (data.type === "suggestionPreference") return Response.json(await saveSuggestionPreference(user.id, project, data.input));
    if (data.type === "review") {
      return Response.json(await decidePhotoReview(user.id, project, data.input));
    }
    if (data.type === "venues") return Response.json(await saveVenueDecisions(user.id, project, data.input));
    if (data.type === "sharing") return Response.json(await editSharing(user.id, project, data.input), { headers: { "cache-control": "private, no-store" } });
    if (data.type === "board") return Response.json(await editBoard(user.id, project, data.input));
    if (data.type === "assign") return Response.json({ memory: await assignPhotos(user.id, project, data.input) });
    if (data.type === "textFit") {
      if (!await getProject(user.id, project) && !await editableProjectOwner(pool, user.id, project)) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
      const { title, description, location, start, end, picks } = data.input;
      const dates = start && end && start !== end ? start + " – " + end : start || end || "";
      checkStoryFit({ id: data.memory, title: title || "Untitled memory", description, location, dates }, picks);
      return Response.json({ ok: true });
    }
    if (data.type === "memory") return Response.json(await editMemory(user.id, project, data.memory, data.input));
    if (data.type === "story") return Response.json(await editStory(user.id, project, data.memory, data.input) ?? { ok: true });
    if (data.type === "storyBatch") return Response.json(await regenerateNames(user.id, project, data.memories));
    if (data.type === "book") return Response.json({ job: await editBook(user.id, project, data.input) });
    if (data.type === "library") await editLibrary(user.id, project, data.input);
    if (data.type === "analysis") await retryPhoto(user.id, project, data.asset, data.mode);
    return Response.json({ ok: true });
  } catch (error) { return failure(error); }
}
