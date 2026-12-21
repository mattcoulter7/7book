import { randomUUID } from "node:crypto";
import { z } from "zod";
import { pool, transaction } from "@7book/db";
import { auditPlaceDayMemories, syncPlaceDayMemories } from "@7book/domain/place-day";
import { changePhotoPlacement } from "@7book/domain/photo-placement";

async function main() {
  const [command, ownerArg, targetArg] = process.argv.slice(2);
  if (command === "pause" || command === "resume") {
    await pool.query("INSERT INTO service_setting(key,value) VALUES('place_automatic_disabled',to_jsonb($1::boolean)) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[command === "pause"]);
    console.log(JSON.stringify({automaticWritesPaused:command === "pause"}));
    return;
  }
  if (command === "audit" && !ownerArg) {
    const {rows:[result]}=await pool.query(`SELECT coalesce((SELECT value='true'::jsonb FROM service_setting WHERE key='place_automatic_disabled'),false) AS paused,
      (SELECT count(*)::int FROM project_history WHERE review_required) AS reviews_pending,
      (SELECT count(*)::int FROM place_resolution_window WHERE completed_version<requested_version) AS pending_windows`);
    console.log(JSON.stringify(result));return;
  }
  const owner=z.uuid().parse(ownerArg),target=z.uuid().parse(targetArg);
  if(command === "rollback-change"){
    const {rows:[change]}=await pool.query<{project:string|null}>("SELECT project FROM place_change WHERE id=$1 AND owner=$2 AND actor=$2",[target,owner]);
    if(!change)throw new Error("Placement change unavailable");
    await changePhotoPlacement(owner,change.project,{op:"undoPlacement",change:target,request:randomUUID()});
    console.log("Placement change undone.");return;
  }
  if(command!=="audit"&&command!=="repair")throw new Error("Use audit, pause, resume, audit <owner> <book>, repair <owner> <book>, or rollback-change <owner> <change>.");
  const result=await transaction(async tx=>{
    if(!(await tx.query("SELECT 1 FROM project WHERE id=$1 AND owner=$2 AND NOT historical_archive FOR UPDATE",[target,owner])).rowCount)throw new Error("Book unavailable");
    const mismatches=await auditPlaceDayMemories(tx,target);
    if(command==="repair"&&mismatches.length)await syncPlaceDayMemories(tx,target,mismatches);
    return {mismatches:mismatches.length,remaining:(await auditPlaceDayMemories(tx,target)).length};
  });
  console.log(JSON.stringify(result));
}
main().catch(error=>{console.error(error instanceof Error?error.message:"Placement operation failed");process.exitCode=1;}).finally(()=>pool.end());
