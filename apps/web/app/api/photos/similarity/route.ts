import { z } from "zod";
import { BookError, id } from "@7book/contracts";
import { requireAccount, requireOrigin } from "@7book/domain/auth";
import { readPhotoSimilarity } from "@7book/domain/photo-similarity";

const requestShape = z.object({ assets: z.array(id).max(20_000) });

export async function POST(request: Request) {
  try {
    requireOrigin(request);
    const user = await requireAccount(request.headers);
    const reader = request.body?.getReader();
    if (!reader) return Response.json({ message: "Choose a photo collection." }, { status: 400 });
    const decoder = new TextDecoder();
    let bytes = 0;
    let body = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > 800_000) {
        await reader.cancel();
        return Response.json({ message: "Choose a smaller photo collection." }, { status: 413 });
      }
      body += decoder.decode(value, { stream: true });
    }
    const { assets } = requestShape.parse(JSON.parse(body + decoder.decode()));
    return Response.json(await readPhotoSimilarity(user.id, assets), { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    if (error instanceof BookError) return Response.json({ message: error.message }, { status: error.status });
    if (error instanceof z.ZodError || error instanceof SyntaxError) return Response.json({ message: "Choose a photo collection." }, { status: 400 });
    throw error;
  }
}
