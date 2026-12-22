import { z } from "zod";
import { BookError } from "@7book/contracts";
import { requireAccount, requireOrigin } from "@7book/domain/auth";
import { changeDirectoryPreference, directoryPreferenceInput } from "@7book/domain/personal-places";

const headers = { "cache-control": "private, no-store" };

export async function POST(request: Request) {
  try {
    requireOrigin(request);
    const actor = await requireAccount(request.headers);
    if (!actor.onboarded) throw new BookError("PROFILE_REQUIRED", "Complete your profile to save a place.", 403);
    const reader = request.body?.getReader();
    if (!reader) throw new BookError("REQUEST_BODY", "Choose a place action.");
    const decoder = new TextDecoder();
    let body = "";
    let bytes = 0;
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > 4096) {
        await reader.cancel();
        throw new BookError("TOO_LARGE", "The place details are too large.", 413);
      }
      body += decoder.decode(chunk.value, { stream: true });
    }
    const input = directoryPreferenceInput.parse(JSON.parse(body + decoder.decode()));
    return Response.json(await changeDirectoryPreference(actor.id, input), { headers });
  } catch (error) {
    if (error instanceof BookError) return Response.json({ message: error.message, code: error.code }, { status: error.status, headers });
    if (error instanceof z.ZodError || error instanceof SyntaxError) return Response.json({ message: "Check the place name and try again." }, { status: 400, headers });
    throw error;
  }
}
