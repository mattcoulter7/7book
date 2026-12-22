import { z } from "zod";
import { BookError, bookTitle, id, revision } from "@7book/contracts";
import { requireAccount, requireOrigin } from "@7book/domain/auth";
import { bookAction, bookSettingsPreviewSchema, editBook, readBookSettingsPreview, readBookSizePreview } from "@7book/domain/books";
import {isBookSize,type BookSize} from "@7book/book/formats";
import { editLibrary, libraryAction, readLibrary } from "@7book/domain/library";
import { editMemory, editMemorySchema, readMemory, readReplacement, replacePrintPhoto } from "@7book/domain/memories";
import { retryPhoto } from "@7book/domain/photo-analysis";
import { getProject, renameBook } from "@7book/domain/projects";
import { editStory, regenerateNames, storyAction } from "@7book/domain/stories";
import { boardAction, editBoard } from "@7book/domain/board";
import { editableProjectOwner, editSharing, sharingAction } from "@7book/domain/sharing";
import { pool } from "@7book/db";
import { libraryImport } from "@7book/domain/account-gallery";
import { changePhotoPlacement, placementAction, requirePlacementVersion } from "@7book/domain/photo-placement";
import { acknowledgeMigrationReview } from "@7book/domain/place-day-conversion";
import { decidePlaceGroup, groupPlaceAction } from "@7book/domain/place-questions";

type Context = { params: Promise<{ id: string }> };
const operation = z.discriminatedUnion("type", [
  bookSettingsPreviewSchema.extend({ type: z.literal("previewBookSettings") }),
  z.object({ type: z.literal("preparePrintReplacement") }),
  z.object({ type: z.literal("replacePhoto"), input: z.object({ revision, transfer: id, asset: id }) }),
  z.object({ type: z.literal("reviewMigration"), revision, reportHash: z.string().regex(/^[a-f0-9]{64}$/u) }),
  z.object({ type: z.literal("placement"), input: placementAction }),
  z.object({ type: z.literal("placeGroup"), input: groupPlaceAction }),
  z.object({ type: z.literal("sharing"), input: sharingAction }),
  z.object({ type: z.literal("board"), input: boardAction }),
  z.object({ type: z.literal("memory"), memory: id, input: editMemorySchema }),
  z.object({ type: z.literal("story"), memory: id, input: storyAction }),
  z.object({ type: z.literal("storyBatch"), memories: z.union([z.literal("all"), z.array(id).min(1).max(1000)]) }),
  z.object({ type: z.literal("book"), input: bookAction }),
  z.object({ type: z.literal("renameBook"), title: bookTitle, previous: z.string().max(400) }),
  z.object({ type: z.literal("library"), input: libraryAction }),
  z.object({ type: z.literal("analysis"), asset: id, mode: z.enum(["retry", "rate"]) }),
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
    if (query.has("replacement")) {
      if (!own) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
      return Response.json(await readReplacement(user.id, id.parse(query.get("replacement"))), { headers: { "cache-control": "private, no-store" } });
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
    if (data.type === "previewBookSettings") return Response.json(await readBookSettingsPreview(user.id, project, data, request.signal), { headers: { "cache-control": "private, no-store" } });
    if (data.type === "preparePrintReplacement") {
      if (!await getProject(user.id, project)) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
      return Response.json({ library: await libraryImport(user.id) });
    }
    if (data.type === "replacePhoto") {
      await replacePrintPhoto(user.id, project, data.input);
      return Response.json({ saved: true });
    }
    if (data.type === "reviewMigration") return Response.json(await acknowledgeMigrationReview(user.id, project, { revision: data.revision, reportHash: data.reportHash }));
    if (data.type === "placement") {
      requirePlacementVersion(project, data.input);
      return Response.json(await changePhotoPlacement(user.id, project, data.input));
    }
    if (data.type === "placeGroup") return Response.json(await decidePlaceGroup(user.id, project, data.input));
    if (data.type === "renameBook") return Response.json(await renameBook(user.id, project, data.previous, data.title));
    if (data.type === "sharing") return Response.json(await editSharing(user.id, project, data.input), { headers: { "cache-control": "private, no-store" } });
    if (data.type === "board") return Response.json(await editBoard(user.id, project, data.input));
    if (data.type === "memory") return Response.json(await editMemory(user.id, project, data.memory, data.input));
    if (data.type === "story") return Response.json(await editStory(user.id, project, data.memory, data.input) ?? { ok: true });
    if (data.type === "storyBatch") return Response.json(await regenerateNames(user.id, project, data.memories));
    if (data.type === "book") {
      if (data.input.op === "settingsApply" || data.input.op === "settingsUndo") return Response.json(await editBook(user.id, project, data.input), { headers: { "cache-control": "private, no-store" } });
      return Response.json({ job: await editBook(user.id, project, data.input) });
    }
    if (data.type === "library") await editLibrary(user.id, project, data.input);
    if (data.type === "analysis") await retryPhoto(user.id, project, data.asset, data.mode);
    return Response.json({ ok: true });
  } catch (error) { return failure(error); }
}
