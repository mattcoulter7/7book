import { BookError, id } from "@7book/contracts";
import { requireAccount } from "@7book/domain/auth";
import { readBookPhotos } from "@7book/domain/photos";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const headers = { "Cache-Control": "private, no-store" };
  try {
    const user = await requireAccount(request.headers);
    const project = id.safeParse((await params).id);
    if (!project.success) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
    const after = new URL(request.url).searchParams.get("after");
    if (after !== null && !id.safeParse(after).success) throw new BookError("INVALID_PAGE", "This photo page is unavailable.", 400);
    const photos = await readBookPhotos(user.id, project.data, after ?? undefined);
    if (!photos) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
    return Response.json(photos, { headers });
  } catch (error) {
    return Response.json({ message: error instanceof BookError ? error.message : "Could not load the book’s photos." }, {
      status: error instanceof BookError ? error.status : 500, headers,
    });
  }
}
