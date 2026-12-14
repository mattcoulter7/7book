import { z } from "zod";
import { BookError, id } from "@7book/contracts";
import { requireAccount, requireOrigin } from "@7book/domain/auth";
import { findPhotoThumbnail } from "@7book/domain/photos";
import { pool } from "@7book/db";
import { fileResponse } from "@7book/storage";

const headers = { "content-type": "image/jpeg", "cache-control": "private, no-store", "x-content-type-options": "nosniff" };
const failure = (error: unknown) => {
  if (error instanceof BookError) return Response.json({ message: error.message }, { status: error.status });
  if (error instanceof z.ZodError) return Response.json({ message: "Choose one of your library photos." }, { status: 400 });
  throw error;
};

export async function GET(request: Request) {
  try {
    const user = await requireAccount(request.headers);
    const search = new URL(request.url).searchParams.get("library");
    if (search !== null) {
      const { rows } = await pool.query<{ id: string; name: string }>(`SELECT id,name FROM asset
        WHERE owner=$1 AND deleted_at IS NULL AND state='ready' AND position(lower($2) IN lower(name))>0
        ORDER BY created_at DESC,id LIMIT 24`, [user.id, search.trim().slice(0, 120)]);
      return Response.json(rows, { headers: { "cache-control": "private, no-store" } });
    }
    const { rows: [profile] } = await pool.query<{ avatar_asset: string | null; avatar_image: Buffer | null }>(
      "SELECT avatar_asset,avatar_image FROM app_profile WHERE id=$1", [user.id]);
    if (profile?.avatar_image) return new Response(new Uint8Array(profile.avatar_image), { headers });
    const key = profile?.avatar_asset && await findPhotoThumbnail(user.id, profile.avatar_asset);
    return key ? fileResponse(key, "image/jpeg", undefined, false, request) : new Response(null, { status: 404 });
  } catch (error) { return failure(error); }
}

export async function POST(request: Request) {
  try {
    requireOrigin(request);
    const user = await requireAccount(request.headers);
    const query = new URL(request.url).searchParams;
    const asset = query.get("asset");
    const preview = query.has("preview");
    if (asset !== null) {
      const selected = asset === "" ? null : id.parse(asset);
      const { rowCount } = await pool.query(`UPDATE app_profile SET avatar_asset=$2,avatar_image=NULL,avatar_revision=avatar_revision+1
        WHERE id=$1 AND ($2::uuid IS NULL OR EXISTS (SELECT 1 FROM asset a WHERE a.id=$2 AND a.owner=$1 AND a.deleted_at IS NULL AND a.state='ready'))`,
      [user.id, selected]);
      if (!rowCount) throw new BookError("PHOTO_NOT_FOUND", "This library photo is unavailable.", 404);
    } else {
      const reader = request.body?.getReader();
      if (!reader || Number(request.headers.get("content-length")) > 5_000_000) {
        throw new BookError("IMAGE_SIZE", "Choose a photo under 5 MB.", 413);
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.byteLength;
        if (size > 5_000_000) {
          await reader.cancel();
          throw new BookError("IMAGE_SIZE", "Choose a photo under 5 MB.", 413);
        }
        chunks.push(part.value);
      }
      const response = await fetch((process.env.IMAGE_SERVICE_URL ?? "http://127.0.0.1:8000") + (preview ? "/avatar?preview=true" : "/avatar"), {
        method: "POST", body: Buffer.concat(chunks), signal: AbortSignal.timeout(20_000),
      }).catch(() => null);
      if (!response?.ok) throw new BookError("IMAGE_UPLOAD", response?.status === 422
        ? "Choose a supported still photo." : "The photo could not be prepared. Try again.", response?.status === 422 ? 422 : 503);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (preview) return new Response(new Uint8Array(bytes), { headers });
      await pool.query("UPDATE app_profile SET avatar_asset=NULL,avatar_image=$2,avatar_revision=avatar_revision+1 WHERE id=$1", [user.id, bytes]);
    }
    return Response.json({ saved: true });
  } catch (error) { return failure(error); }
}
