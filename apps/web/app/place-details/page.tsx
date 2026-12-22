import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { id } from "@7book/contracts";
import { account } from "@7book/domain/auth";
import { listContextReceipts, readContextReceipt,contextHistoryPage,contextHistoryPageSize } from "@7book/domain/account-context-import";
import { readContextSources } from "@7book/domain/context-source";
import { pool } from "@7book/db";
import { PlaceDetails } from "./PlaceDetails";

export default async function PlaceDetailsPage({ searchParams }: { searchParams: Promise<{ book?: string; fromBook?:string; receipt?: string; return?: string; mixed?:string; intent?:string;imports?:string;manage?:string;focusReceipt?:string }> }) {
  const user = await account(await headers());
  if (!user?.onboarded) redirect("/");
  const allowAdd=!(await pool.query("SELECT 1 FROM service_setting WHERE key='context_grants_disabled' AND value='true'::jsonb")).rowCount;
  const query=await searchParams;
  const bookId=id.optional().parse(query.book??query.fromBook);
  const receipt=id.optional().parse(query.receipt);
  const focusReceipt=id.optional().safeParse(query.focusReceipt).data;
  const historyPage=contextHistoryPage(query.imports);
  const ownedBook=async(id:string|undefined)=>id?(await pool.query<{id:string;title:string}>("SELECT id,title FROM project WHERE id=$1 AND owner=$2 AND NOT library_import AND archived_at IS NULL AND NOT conversion_draft AND NOT historical_archive",[id,user.id])).rows[0]:undefined;
  const requestedBook=await ownedBook(bookId);
  if(query.book&&!requestedBook)notFound();
  const [active, receipts, sources, library]=await Promise.all([
    receipt?readContextReceipt(user.id,receipt).catch(()=>null):null,listContextReceipts(user.id,undefined,(historyPage-1)*contextHistoryPageSize,contextHistoryPageSize+1),readContextSources(user.id,null),
    pool.query("SELECT 1 FROM asset WHERE owner=$1 AND deleted_at IS NULL LIMIT 1",[user.id]),
  ]);
  if(receipt&&!active)notFound();
  // An import's saved origin determines its consent choice, even when resumed
  // through Reports without a book query or from a different book's history.
  const book=active?active.project===requestedBook?.id?requestedBook:await ownedBook(active.project??undefined):requestedBook;
  const returnBook=requestedBook??book;
  const returnPath=query.return&&/^\/(?:photos|places|reports|privacy|connected-accounts|help|projects\/[a-f0-9-]{36})(?:[?#]|$)/iu.test(query.return)&&!query.return.includes("\\")?query.return:returnBook?`/projects/${returnBook.id}?view=photos`:"/photos";
  return <PlaceDetails key={`${receipt??"new"}:${historyPage}`} project={book} returnPath={returnPath} initial={active} receipts={receipts} sources={sources} mixed={query.mixed==="1"} intent={id.optional().safeParse(query.intent).data} allowAdd={allowAdd} historyFocus={Boolean(query.imports||query.manage==="1"||focusReceipt)} focusImports={Boolean(query.imports||focusReceipt)} focusReceipt={focusReceipt} historyPage={historyPage} historyPageSize={contextHistoryPageSize} hasPhotos={Boolean(library.rowCount)} timezone={user.timezone}/>;
}
