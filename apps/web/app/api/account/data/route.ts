import archiver from "archiver";
import { Readable } from "node:stream";
import { account } from "@7book/domain/auth";
import { accountData } from "@7book/domain/account-lifecycle";
import { pool } from "@7book/db";
import { readBlob } from "@7book/storage";

export async function GET(request: Request) {
  const user = await account(request.headers);
  if (!user?.onboarded) return new Response(null, { status: 401 });
  if (new URL(request.url).searchParams.get("photos") === "1") {
    const [information, { rows: photos }] = await Promise.all([accountData(user.id),
      pool.query<{ id: string; name: string; original_key: string }>(`SELECT id,name,original_key FROM asset
        WHERE owner=$1 AND NOT purge_pending ORDER BY created_at,id`, [user.id])]);
    const archive = archiver("zip", { store: true, forceZip64: true });
    archive.append(JSON.stringify(information, null, 2), { name: "7book-account.json" });
    for (const photo of photos) {
      const name = photo.name.replace(/[/\\:\p{Cc}]/gu, "_").slice(0, 160);
      const input = Readable.from((async function* () { yield* await readBlob(photo.original_key); })());
      input.on("error", (error) => archive.destroy(error));
      archive.append(input, { name: "photos/" + photo.id + "-" + name });
    }
    request.signal.addEventListener("abort", () => archive.destroy(), { once: true });
    void archive.finalize().catch((error) => archive.destroy(error));
    return new Response(Readable.toWeb(archive) as ReadableStream<Uint8Array>, { headers: {
      "Cache-Control": "private, no-store", "Content-Type": "application/zip",
      "Content-Disposition": 'attachment; filename="7book-account.zip"',
    } });
  }
  return Response.json(await accountData(user.id), { headers: {
    "Cache-Control": "private, no-store", "Content-Disposition": 'attachment; filename="7book-account.json"',
  } });
}
