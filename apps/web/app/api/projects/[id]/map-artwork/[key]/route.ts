import { id } from "@7book/contracts";
import { account } from "@7book/domain/auth";
import { readBookMapArtwork } from "@7book/domain/book-map-artwork";

export async function GET(request: Request, context: { params: Promise<{ id: string; key: string }> }) {
  const user = await account(request.headers);
  const params = await context.params;
  const project = id.safeParse(params.id);
  if (!user?.onboarded || !project.success || !/^[a-f0-9]{64}$/u.test(params.key)) return new Response(null, { status: 404 });
  const png = await readBookMapArtwork(user.id, project.data, params.key);
  return png ? new Response(new Uint8Array(png), { headers: { "content-type": "image/png", "cache-control": "private, max-age=86400" } })
    : new Response(null, { status: 404 });
}
