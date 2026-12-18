import { BookError } from "@7book/contracts";
import { requireAccount, requireOrigin } from "@7book/domain/auth";
import { driveImport, startDriveImport } from "@7book/domain/google-drive";

export async function POST(request: Request) {
  try {
    requireOrigin(request);
    const user = await requireAccount(request.headers);
    if (!user.onboarded) return new Response(null, { status: 403 });
    const reader = request.body?.getReader();
    const decoder = new TextDecoder();
    let body = "", bytes = 0;
    while (reader) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > 20_000) {
        await reader.cancel();
        return Response.json({ message: "Choose fewer files." }, { status: 413 });
      }
      body += decoder.decode(value, { stream: true });
    }
    const input = driveImport.safeParse(JSON.parse(body + decoder.decode()));
    if (!input.success) return Response.json({ message: "Choose files from Google Drive again." }, { status: 400 });
    return Response.json({ batch: await startDriveImport(user.id, input.data) });
  } catch (error) {
    if (error instanceof BookError) return Response.json({ message: error.message }, { status: error.status });
    if (error instanceof SyntaxError) return Response.json({ message: "Choose files from Google Drive again." }, { status: 400 });
    throw error;
  }
}
