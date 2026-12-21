import { randomUUID } from "node:crypto";
import { z } from "zod";
import { pool, transaction } from "@7book/db";
import { dryRunConversion, prepareConversion, advanceConversion, activateConversion, rollbackConversion, conversionReview, acknowledgeConversion } from "@7book/domain/place-day-conversion";
import { auditPlaceDayMemories, syncPlaceDayMemories } from "@7book/domain/place-day";
import { changePhotoPlacement } from "@7book/domain/photo-placement";

async function main() {
  const [command, ownerArg, targetArg, revisionArg, hashArg] = process.argv.slice(2);
  if (command === "disable-automatic") {
    await pool.query("INSERT INTO service_setting(key,value) VALUES('v2_automatic_disabled','true') ON CONFLICT(key) DO UPDATE SET value=excluded.value");
    console.log("Automatic placement disabled. Existing manual corrections and exports remain available.");
    return;
  }
  if (command === "disable-new-books") {
    await pool.query("INSERT INTO service_setting(key,value) VALUES('v2_new_books_disabled','true') ON CONFLICT(key) DO UPDATE SET value=excluded.value");
    console.log("New books use the legacy pipeline. Existing place-day books remain available.");
    return;
  }
  const owner = z.uuid().parse(ownerArg);
  if (command === "enroll" || command === "unenroll") {
    await pool.query(`INSERT INTO service_setting(key,value) VALUES('v2_enabled_owners',CASE WHEN $2 THEN jsonb_build_object($1::text,true) ELSE '{}'::jsonb END)
      ON CONFLICT(key) DO UPDATE SET value=CASE WHEN $2 THEN service_setting.value||excluded.value ELSE service_setting.value-$1::text END`,
    [owner, command === "enroll"]);
    return;
  }
  const target = z.uuid().parse(targetArg);
  let result: unknown;
  switch (command) {
    case "dry-run": result = await dryRunConversion(owner, target); break;
    case "prepare": result = await prepareConversion(owner, target); break;
    case "advance": result = await advanceConversion(owner, target); break;
    case "review": result = await conversionReview(owner, target); break;
    case "acknowledge": result = await acknowledgeConversion(owner, target, { revision: z.coerce.number().int().positive().parse(revisionArg), reportHash: z.string().regex(/^[a-f0-9]{64}$/u).parse(hashArg) }); break;
    case "activate": result = await activateConversion(owner, target); break;
    case "rollback": result = await rollbackConversion(owner, target); break;
    case "rollback-change": {
      const { rows: [change] } = await pool.query<{ project: string | null }>("SELECT project FROM place_change WHERE id=$1 AND owner=$2 AND actor=$2", [target, owner]);
      if (!change) throw new Error("Placement change unavailable");
      result = await changePhotoPlacement(owner, change.project, { op: "undoPlacement", change: target, request: randomUUID() }); break;
    }
    case "audit":
    case "repair":
      result = await transaction(async (tx) => {
        if (!(await tx.query("SELECT 1 FROM project WHERE id=$1 AND owner=$2 AND pipeline_version=2 FOR UPDATE", [target, owner])).rowCount)
          throw new Error("Book unavailable");
        const mismatches = await auditPlaceDayMemories(tx, target);
        if (command === "repair" && mismatches.length) await syncPlaceDayMemories(tx, target, mismatches);
        return { mismatches, remaining: await auditPlaceDayMemories(tx, target) };
      }); break;
    default: throw new Error("Use dry-run, prepare, advance, review, acknowledge, activate, rollback, rollback-change, audit, repair, enroll, unenroll, disable-automatic or disable-new-books.");
  }
  console.log(JSON.stringify(result, null, 2));
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
