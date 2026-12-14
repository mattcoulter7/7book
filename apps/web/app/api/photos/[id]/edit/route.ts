import { z } from "zod";
import { BookError, id } from "@7book/contracts";
import { photoEdit } from "@7book/contracts/photo-edit";
import { requireAccount, requireOrigin } from "@7book/domain/auth";
import { editPhoto } from "@7book/domain/photo-edit";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    requireOrigin(request);
    const actor = await requireAccount(request.headers);
    if (Number(request.headers.get("content-length")) > 2048) return new Response(null, { status: 413 });
    const reader = request.body?.getReader();
    if (!reader) throw new BookError("INVALID_INPUT", "Choose an edit to apply.");
    const decoder = new TextDecoder();
    let size = 0;
    let body = "";
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 2048) { await reader.cancel(); return new Response(null, { status: 413 }); }
      body += decoder.decode(part.value, { stream: true });
    }
    const input = photoEdit.parse(JSON.parse(body + decoder.decode()));
    return Response.json(await editPhoto(actor.id, id.parse((await params).id), input));
  } catch (error) {
    if (error instanceof BookError) return Response.json({ message: error.message }, { status: error.status });
    if (error instanceof z.ZodError || error instanceof SyntaxError) {
      return Response.json({ message: "Check the photo edit and try again." }, { status: 400 });
    }
    throw error;
  }
}
