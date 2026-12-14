import { id, BookError } from "@7book/contracts";
import { requireAccount } from "@7book/domain/auth";
import { getProject } from "@7book/domain/projects";
import { readPhotoMap } from "@7book/domain/photos";

export async function GET(request: Request) {
  try {
    const user = await requireAccount(request.headers);
    const query = new URL(request.url).searchParams;
    const project = id.safeParse(query.get("project"));
    const memory = id.safeParse(query.get("memory"));
    const context = id.safeParse(query.get("context"));
    if (query.has("project") && (!project.success || !await getProject(user.id, project.data))
      || query.has("memory") && (!project.success || !memory.success)) return new Response(null, { status: 404 });
    if (query.has("context") && (!context.success || !await getProject(user.id, context.data))) return new Response(null, { status: 404 });
    return Response.json({ ...await readPhotoMap(user.id, project.data, memory.data, context.data),
      googleMapsBrowserKey: process.env.GOOGLE_MAPS_BROWSER_KEY?.trim() || null }, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    if (error instanceof BookError) return Response.json({ message: error.message }, { status: error.status });
    throw error;
  }
}
