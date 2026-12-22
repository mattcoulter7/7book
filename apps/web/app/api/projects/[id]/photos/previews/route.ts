import { id } from "@7book/contracts";
import { account } from "@7book/domain/auth";
import { stagedUploadPreview } from "@7book/domain/upload-preview";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
  const missing = () => new Response(null, { status: 404, headers });
  const actor = await account(request.headers);
  const project = id.safeParse((await params).id);
  const query = new URL(request.url).searchParams;
  const batch = id.safeParse(query.get("batch"));
  const upload = id.safeParse(query.get("upload"));
  if (!actor || !project.success || !batch.success || !upload.success) return missing();
  const image = await stagedUploadPreview(actor.id, project.data, batch.data, upload.data, request.signal);
  return image ? new Response(image, { headers: { ...headers, "Content-Type": "image/jpeg", "Content-Length": String(image.byteLength) } }) : missing();
}
