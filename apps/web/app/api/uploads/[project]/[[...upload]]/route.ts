import { randomUUID } from "node:crypto";
import { FileStore } from "@tus/file-store";
import { Server } from "@tus/server";
import { BookError, id } from "@7book/contracts";
import { hasPhotoExtension, isPhotoArchive, maxArchiveBytes, maxPhotoBytes, uploadLifetimeMs } from "@7book/contracts/photos";
import { standaloneContextProduct, maxContextBytes, maxSmallContextBytes, type ContextScope } from "@7book/contracts/takeout";
import { pool } from "@7book/db";
import { origin, requireAccount, requireOrigin } from "@7book/domain/auth";
import { expeditePhotoUpload, photoStaging, registerPhotoUpload } from "@7book/domain/photo-ingestion";
import { storagePath } from "@7book/storage";
import { expediteContextUpload, registerContextTransfer } from "@7book/domain/account-context-import";

export const runtime = "nodejs";

type UploadRequest = { owner: string; project: string; upload?: string };
const requests = new WeakMap<Request, UploadRequest>();
let server: Server | undefined;

function uploadServer() {
  if (server) return server;
  const datastore = new FileStore({ directory: storagePath(photoStaging), expirationPeriodInMilliseconds: uploadLifetimeMs });
  datastore.extensions = ["creation", "expiration"];
  server = new Server({
    path: "/api/uploads",
    datastore,
    maxSize: maxArchiveBytes,
    allowedOrigins: [origin],
    namingFunction: (_request, metadata) => {
      const transfer = id.safeParse(metadata?.transfer);
      return transfer.success ? transfer.data : randomUUID();
    },
    getFileIdFromRequest: (request) => requests.get(request)?.upload,
    generateUrl: (request, { id }) => `/api/uploads/${requests.get(request)!.project}/${id}`,
    async onUploadCreate(request, upload) {
      const { owner, project } = requests.get(request)!;
      const batch = id.safeParse(upload.metadata?.batch);
      const name = upload.metadata?.name?.replace(/[/\\\p{Cc}]/gu, "").trim() ?? "";
      if (project === "context") {
        if (!batch.success || !upload.size) throw new BookError("CONTEXT_FILE", "Choose a place-details file.", 400);
        await registerContextTransfer(owner, batch.data, upload.id, name, upload.size);
        return { metadata: { name } };
      }
      // Uppy serialises every allowlisted missing metadata value as "undefined".
      const scope = upload.metadata?.contextScope === "undefined" ? undefined : upload.metadata?.contextScope;
      const targetValue = upload.metadata?.contextTarget === "undefined" ? undefined : upload.metadata?.contextTarget;
      const target = targetValue ? id.safeParse(targetValue) : null;
      const intentValue = upload.metadata?.bookIntent === "undefined" ? undefined : upload.metadata?.bookIntent;
      const intent = intentValue ? id.parse(intentValue) : undefined;
      const expectedValue = upload.metadata?.expectedFiles;
      const expectedFiles = expectedValue && expectedValue !== "undefined" ? Number(expectedValue) : undefined;
      const selectionValue = upload.metadata?.selectionOrder;
      const selectionOrder = selectionValue !== undefined && selectionValue !== "undefined" ? Number(selectionValue) : undefined;
      if (selectionOrder !== undefined && (!selectionValue || !/^\d+$/u.test(selectionValue) || !Number.isInteger(selectionOrder) || selectionOrder >= 50000)) throw new BookError("INVALID_UPLOAD", "Choose a smaller group of files.", 400);
      if (expectedFiles !== undefined && (!Number.isInteger(expectedFiles) || expectedFiles < 1 || expectedFiles > 50000)) throw new BookError("INVALID_UPLOAD", "Choose a smaller group of files.", 400);
      if (scope && !["book", "batch", "library"].includes(scope) || target && !target.success) throw new BookError("CONTEXT_SCOPE", "Choose where to use your context files.", 400);
      const context = scope === "book" || scope === "batch" || scope === "library" ? { scope: scope as ContextScope, target: target?.success ? target.data : null, activity: upload.metadata?.contextActivity === "1" } : undefined;
      const product = context && standaloneContextProduct(name);
      if (!batch.success || !upload.size || !(hasPhotoExtension(name) || isPhotoArchive(name) || product) || Array.from(name).length > 255) {
        throw new BookError("INVALID_PHOTO", "Choose a photo file or ZIP archive.", 400);
      }
      const limit = product ? product === "timeline" ? maxContextBytes : maxSmallContextBytes : maxPhotoBytes;
      if (!isPhotoArchive(name) && upload.size > limit) throw new BookError("PHOTO_TOO_LARGE", product ? "This context file is too large." : "Photos can be up to 100 MiB.", 413);
      await registerPhotoUpload({ upload: upload.id, project, owner, batch: batch.data, name, bytes: upload.size,
        relative: upload.metadata?.relativePath ?? undefined, device: true, context, bookIntent: intent, expectedFiles, selectionOrder });
      return { metadata: { name } };
    },
    async onUploadFinish(request, upload) {
      const expedite = requests.get(request)?.project === "context" ? expediteContextUpload : expeditePhotoUpload;
      await expedite(upload.id).catch(() => console.warn("Transfer completion will be reconciled by the worker"));
      return {};
    },
    onResponseError(_request, error) {
      if (error instanceof BookError) return { status_code: error.status, body: error.message };
      if ("status_code" in error && error.status_code < 500) return undefined;
      console.warn("Photo transfer failed", error instanceof Error ? error.name : "Tus error");
      return { status_code: 500, body: "7book could not save this transfer. Try again." };
    },
  });
  return server;
}

type Context = { params: Promise<{ project: string; upload?: string[] }> };

async function handle(request: Request, { params }: Context) {
  const headers = { "Tus-Resumable": "1.0.0", "Cache-Control": "no-store" };
  try {
    if (request.method === "POST" || request.method === "PATCH") requireOrigin(request);
    const user = await requireAccount(request.headers);
    const { project, upload = [] } = await params;
    const creation = request.method === "POST";
    const options = request.method === "OPTIONS";
    if ((project !== "context" && !id.safeParse(project).success) || upload.length > 1 || (creation && upload.length) ||
      ((upload.length || (!creation && !options)) && !id.safeParse(upload[0]).success)) {
      throw new BookError("TRANSFER_NOT_FOUND", "Transfer not found.", 404);
    }
    if (upload.length) {
      const result = project === "context" ? await pool.query(`SELECT 1 FROM context_import_file f JOIN context_import_receipt r ON r.id=f.receipt AND r.owner=f.owner
        WHERE f.id=$1 AND f.owner=$2 AND f.state='transferring' AND r.state='inspecting' AND NOT EXISTS(SELECT 1 FROM account_data_request d WHERE d.owner=f.owner AND d.kind='close' AND d.state='requested')`, [upload[0],user.id])
        : await pool.query(`SELECT 1 FROM upload_session WHERE id=$1 AND project=$2 AND owner=$3
        AND (state IN ('transferring','uploaded') OR $4 AND state='staged')`, [upload[0], project, user.id, request.method === "HEAD"]);
      if (!result.rowCount) throw new BookError("TRANSFER_NOT_FOUND", "Transfer not found.", 404);
    }
    if (creation && (!/^[1-9]\d*$/.test(request.headers.get("upload-length") ?? "") ||
      request.headers.get("content-type")?.startsWith("application/offset+octet-stream"))) {
      throw new BookError("INVALID_PHOTO_LENGTH", "Choose a photo with a known size.", 400);
    }
    requests.set(request, { owner: user.id, project, upload: upload[0] });
    return await uploadServer().handleWeb(request);
  } catch (error) {
    const message = error instanceof BookError ? error.message : "7book could not open this transfer. Try again.";
    return new Response(request.method === "HEAD" ? null : message, {
      status: error instanceof BookError ? error.status : 500, headers,
    });
  } finally {
    requests.delete(request);
  }
}

export const POST = handle;
export const HEAD = handle;
export const PATCH = handle;
export const OPTIONS = handle;
