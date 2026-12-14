import { id } from "@7book/contracts";
import { pool } from "@7book/db";
import { account } from "@7book/domain/auth";
import { fileResponse } from "@7book/storage";

export async function GET(request: Request, { params }: { params: Promise<{ id: string; job: string; file: string }> }) {
  const user = await account(request.headers);
  const { id: project, job, file } = await params;
  if (!user || !id.safeParse(project).success || !id.safeParse(job).success) return new Response(null, { status: 404 });
  const page = /^page-([1-9]\d{0,4})\.(pdf|png)$/.exec(file);
  if (!["book.pdf", "pages.zip", "page-images.zip"].includes(file) && !page) return new Response(null, { status: 404 });
  const { rows: [record] } = await pool.query<{ artifact: { key: string; pages: number; pageImages?: boolean } }>(`SELECT artifact FROM export_job
    WHERE project=$1 AND id=$2 AND owner=$3 AND state='done' AND artifact IS NOT NULL AND expires_at>now()`, [project, job, user.id]);
  if (!record || (file === "page-images.zip" && !record.artifact.pageImages) || (page && Number(page[1]) > record.artifact.pages)) {
    return new Response(null, { status: 404 });
  }
  const mime = file.endsWith(".zip") ? "application/zip" : file.endsWith(".png") ? "image/png" : "application/pdf";
  return fileResponse(record.artifact.key + "/" + file, mime, file, false, request).catch(() => new Response(null, { status: 404 }));
}
export const HEAD = GET;
