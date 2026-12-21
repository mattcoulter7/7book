import { createHash } from "node:crypto";
import { BookError } from "@7book/contracts";
import { pool, transaction } from "@7book/db";
import { readBook } from "./books";
import { auditPlaceDayMemories } from "./place-day";

export type MigrationReport = { assets: number; keys: {key:string;assets:string[];provenance:string[];oldMemories:string[]}[]; unplaced:string[]; conflicts:string[] };
const hash = (report:MigrationReport) => createHash("sha256").update(JSON.stringify(report)).digest("hex");

export async function readMigrationReview(owner:string, project:string) {
  const {rows:[record]}=await pool.query<{revision:number;review_required:boolean;report:MigrationReport;archived_project:string;prior_scene:unknown}>(`SELECT p.revision,h.review_required,h.report,h.archived_project,h.prior_scene
    FROM project_history h JOIN project p ON p.id=h.project WHERE p.id=$1 AND p.owner=$2 AND NOT p.historical_archive`,[project,owner]);
  if(!record)return null;
  const {rows:originalMemories}=await pool.query<{id:string;title:string;description:string;context_note:string;note_printable:boolean}>(
    "SELECT id,title,description,context_note,note_printable FROM memory WHERE project=$1 ORDER BY position,id",[record.archived_project]);
  return {revision:record.revision,reviewRequired:record.review_required,report:record.report,reportHash:hash(record.report),originalMemories,priorScene:record.prior_scene};
}

export async function acknowledgeMigrationReview(owner:string,project:string,expected:{revision:number;reportHash:string}) {
  const proof=await readBook(owner,project);
  return transaction(async tx=>{
    const {rows:[record]}=await tx.query<{revision:number;review_required:boolean;report:MigrationReport}>(`SELECT p.revision,h.review_required,h.report FROM project_history h
      JOIN project p ON p.id=h.project WHERE p.id=$1 AND p.owner=$2 AND p.archived_at IS NULL AND NOT p.historical_archive FOR UPDATE OF p,h`,[project,owner]);
    if(!record)throw new BookError("BOOK_NOT_FOUND","Book not found.",404);
    if(!record.review_required)return {revision:record.revision,reviewed:true};
    if(!proof||proof.blocked||proof.book.revision!==record.revision||record.revision!==expected.revision||hash(record.report)!==expected.reportHash||
      (await auditPlaceDayMemories(tx,project)).length)throw new BookError("CONVERSION_REVIEW","Review the current book and saved choices before continuing.",409);
    await tx.query("UPDATE project_history SET review_required=false,reviewed_at=now() WHERE project=$1",[project]);
    return {revision:record.revision,reviewed:true};
  });
}
