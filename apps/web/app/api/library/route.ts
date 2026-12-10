import { z } from "zod";
import { BookError, id } from "@7book/contracts";
import { requireAccount, requireOrigin } from "@7book/domain/auth";
import { inspectAsset, readAccountGallery, updateGallery } from "@7book/domain/account-gallery";
import { receiveSidecar } from "@7book/domain/metadata";
import { listLibraryRemovals } from "@7book/domain/asset-lifecycle";

function failure(error: unknown) {
  if (error instanceof BookError) return Response.json({ message: error.message }, { status: error.status });
  if (error instanceof z.ZodError || error instanceof SyntaxError) return Response.json({ message: "Check the photo details and try again." }, { status: 400 });
  throw error;
}

export async function GET(request: Request) {
  try {
    const user = await requireAccount(request.headers);
    const query = new URL(request.url).searchParams;
    const asset = id.optional().parse(query.get("asset") ?? undefined);
    const project = id.optional().parse(query.get("project") ?? undefined);
    const result = query.get("removed") === "1" ? await listLibraryRemovals(user.id)
      : asset ? await inspectAsset(user.id, asset, project) : await readAccountGallery(user.id, project, query.get("reuse") === "1");
    return Response.json(result, { headers: { "cache-control": "private, no-store" } });
  } catch (error) { return failure(error); }
}

export async function POST(request: Request) {
  try {
    requireOrigin(request);
    const user = await requireAccount(request.headers);
    const reader = request.body?.getReader();
    if (!reader) throw new BookError("REQUEST_BODY", "Choose a photo action.");
    const decoder = new TextDecoder();
    let size = 0;
    let body = "";
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > 220_000) { await reader.cancel(); throw new BookError("TOO_LARGE", "This photo update is too large.", 413); }
      body += decoder.decode(chunk.value, { stream: true });
    }
    const input = JSON.parse(body + decoder.decode());
    if (input?.op === "sidecar") return Response.json(await receiveSidecar(user.id, id.parse(input.project), input));
    return Response.json(await updateGallery(user.id, input) ?? { ok: true });
  } catch (error) { return failure(error); }
}
