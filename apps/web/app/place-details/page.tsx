import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { id } from "@7book/contracts";
import { account } from "@7book/domain/auth";
import { accountContextEnabled, listContextReceipts, readContextReceipt,contextHistoryPage,contextHistoryPageSize } from "@7book/domain/account-context-import";
import { contextEnabled } from "@7book/domain/context-types";
import { readContextSources } from "@7book/domain/context-source";
import { v2Owner } from "@7book/domain/photo-placement";
import { pool } from "@7book/db";
import { PlaceDetails } from "./PlaceDetails";

export default async function PlaceDetailsPage({ searchParams }: { searchParams: Promise<{ book?: string; fromBook?:string; receipt?: string; return?: string; mixed?:string; intent?:string;imports?:string }> }) {
  const user = await account(await headers());
  if (!user?.onboarded) redirect("/");
  if (!contextEnabled() || !await v2Owner(pool,user.id)) notFound();
  const allowAdd=accountContextEnabled()&&!(await pool.query("SELECT 1 FROM service_setting WHERE key='v23_context_grants_disabled' AND value='true'::jsonb")).rowCount;
  const query=await searchParams;
  const bookId=id.optional().parse(query.book??query.fromBook);
  const receipt=id.optional().parse(query.receipt);
  const historyPage=contextHistoryPage(query.imports);
  const book=bookId?(await pool.query<{id:string;title:string}>("SELECT id,title FROM project WHERE id=$1 AND owner=$2 AND pipeline_version=2 AND NOT library_import AND archived_at IS NULL AND NOT conversion_draft",[bookId,user.id])).rows[0]:undefined;
  if(query.book&&!book)notFound();
  const returnPath=query.return&&/^\/(?:photos|places|reports|privacy|projects\/[a-f0-9-]{36})(?:[?#]|$)/iu.test(query.return)&&!query.return.includes("\\")?query.return:book?`/projects/${book.id}?view=photos`:"/photos";
  const [active, receipts, sources]=await Promise.all([
    receipt?readContextReceipt(user.id,receipt).catch(()=>null):null,listContextReceipts(user.id,undefined,(historyPage-1)*contextHistoryPageSize,contextHistoryPageSize+1),readContextSources(user.id,null),
  ]);
  if(receipt&&!active)notFound();
  return <PlaceDetails key={`${receipt??"new"}:${historyPage}`} project={book} returnPath={returnPath} initial={active} receipts={receipts} sources={sources} mixed={query.mixed==="1"} intent={id.optional().safeParse(query.intent).data} allowAdd={allowAdd} historyPage={historyPage} historyPageSize={contextHistoryPageSize} timezone={user.timezone}/>;
}
