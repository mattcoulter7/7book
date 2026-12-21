import { BookError, id } from "@7book/contracts";
import { photoSearch } from "@7book/contracts/photo-search";
import { requireAccount, requireOrigin } from "@7book/domain/auth";
import { readPhotoSearch } from "@7book/domain/photo-search";
import { gallerySelectionMembership } from "@7book/domain/gallery-selection";

export async function POST(request: Request) {
  const headers = { "cache-control": "private, no-store" };
  try {
    requireOrigin(request);
    const user = await requireAccount(request.headers);
    if (!user.onboarded) throw new BookError("PROFILE_REQUIRED", "Complete your profile to search photos.", 403);
    const reader = request.body?.getReader();
    if (!reader) return Response.json({ message: "Enter a photo search." }, { status: 400, headers });
    const decoder = new TextDecoder();
    let size = 0, body = "";
    for (;;) {
      const result = await reader.read();
      if (result.done) break;
      size += result.value.length;
      if (size > 180_000) { await reader.cancel(); return Response.json({ message: "This search area is too detailed." }, { status: 413, headers }); }
      body += decoder.decode(result.value, { stream: true });
    }
    let parsed: unknown;
    try { parsed = JSON.parse(body + decoder.decode()); }
    catch { return Response.json({ message: "Check the photo search and try again." }, { status: 400, headers }); }
    const input = photoSearch.safeParse(parsed);
    if (!input.success || input.data.visual && !input.data.text) {
      return Response.json({ message: "Check the photo search and try again." }, { status: 400, headers });
    }
    const result = await readPhotoSearch(user.id, input.data, request.signal);
    const selection = id.safeParse(parsed && typeof parsed === "object" && "selection" in parsed ? parsed.selection : undefined);
    if (selection.success && result.gallery) return Response.json({ ...result, selected: await gallerySelectionMembership(user.id, selection.data,
      input.data.project, Boolean(input.data.reuse), result.gallery.photos.map(({ id }) => id)) }, { headers });
    return Response.json(result, { headers });
  } catch (error) {
    if (error instanceof BookError) return Response.json({ message: error.message }, { status: error.status, headers });
    throw error;
  }
}
