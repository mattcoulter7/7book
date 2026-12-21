import { z } from "zod";
import { BookError, id } from "@7book/contracts";
import { requireAccount, requireOrigin } from "@7book/domain/auth";
import { accountContextAction, beginContextReceipt, cancelContextReceipt, confirmContextReceipt, listContextReceipts, readContextReceipt, prepareContextPromotion,contextHistoryPage,contextHistoryPageSize } from "@7book/domain/account-context-import";
import { contextRemovalImpact, readContextSources, removeContextGrants } from "@7book/domain/context-source";
import { pool } from "@7book/db";

const headers = { "cache-control": "private, no-store" };
function failed(error: unknown) {
  if (error instanceof BookError) return Response.json({ message: error.message }, { status: error.status, headers });
  if (error instanceof z.ZodError || error instanceof SyntaxError) return Response.json({ message: "Check your place details and try again." }, { status: 400, headers });
  throw error;
}

export async function GET(request: Request) {
  try {
    const owner = await requireAccount(request.headers);
    const params = new URL(request.url).searchParams;
    const source = id.optional().parse(params.get("source") ?? undefined);
    if (source) return Response.json(await contextRemovalImpact(pool, owner.id, source, params.get("everywhere") === "1"), { headers });
    if (params.get("sources") === "1") return Response.json(await readContextSources(owner.id, null), { headers });
    const receipt = id.optional().parse(params.get("receipt") ?? undefined);
    const after=z.string().regex(/^(?:library|[a-f0-9-]{36}):[a-f0-9-]{36}$/iu).optional().parse(params.get("after")??undefined);
    const page=contextHistoryPage(params.get("imports"));
    return Response.json(receipt ? await readContextReceipt(owner.id, receipt,after) : await listContextReceipts(owner.id,undefined,(page-1)*contextHistoryPageSize,contextHistoryPageSize+(params.has("imports")?1:0)), { headers });
  } catch (error) { return failed(error); }
}

export async function POST(request: Request) {
  try {
    requireOrigin(request);
    const owner = await requireAccount(request.headers);
    const reader = request.body?.getReader();
    if (!reader) throw new BookError("CONTEXT_REQUEST", "Choose your place details.", 400);
    const decoder = new TextDecoder();
    let raw = "", bytes = 0;
    for (;;) {
      const result = await reader.read();
      if (result.done) break;
      bytes += result.value.length;
      if (bytes > 16_384) { await reader.cancel(); throw new BookError("CONTEXT_REQUEST", "Choose your place details again.", 413); }
      raw += decoder.decode(result.value, { stream: true });
    }
    const incoming = JSON.parse(raw + decoder.decode());
    const removal = z.object({op:z.literal("remove"),source:id,everywhere:z.boolean(),impact:z.string().regex(/^[a-f0-9]{64}$/u)}).safeParse(incoming);
    if (removal.success) return Response.json(await removeContextGrants(owner.id,removal.data.source,removal.data.everywhere,removal.data.impact), { headers });
    const input = accountContextAction.parse(incoming);
    const result = input.op === "begin" ? await beginContextReceipt(owner.id, input)
      : input.op === "promote" ? await prepareContextPromotion(owner.id,input.source,input.request)
      : input.op === "confirm" ? await confirmContextReceipt(owner.id, input) : await cancelContextReceipt(owner.id, input.receipt);
    return Response.json(result, { headers });
  } catch (error) { return failed(error); }
}
