import {pool,transaction} from "@7book/db";
import {id} from "@7book/contracts";
import {retractContextReceiptPage} from "@7book/domain/context-backfill";

async function inventory(){
  return (await pool.query(`SELECT
    (SELECT coalesce((SELECT value='true'::jsonb FROM service_setting WHERE key='v23_context_grants_disabled'),false)) AS grants_paused,
    (SELECT coalesce((SELECT value='true'::jsonb FROM service_setting WHERE key='v23_context_writes_disabled'),false)) AS writes_paused,
    (SELECT count(*)::int FROM context_import WHERE state='active') AS active_sources,
    (SELECT count(*)::int FROM context_import_receipt WHERE state='confirmed') AS confirmed_receipts,
    (SELECT count(*)::int FROM context_receipt_backfill) AS pending_members,
    (SELECT count(*)::int FROM place_resolution_window WHERE context_requested_version>completed_version) AS pending_windows,
    (SELECT count(*)::int FROM photo_place_decision WHERE mode IN ('manual','clear')) AS explicit_decisions,
    (SELECT count(*)::int FROM export_job WHERE state='done') AS finished_exports`)).rows[0];
}

async function main(){
  const [command,ownerInput,receiptInput]=process.argv.slice(2);
  if(command==="audit-receipt"||command==="retract-receipt"){
    const owner=id.parse(ownerInput),receipt=id.parse(receiptInput);
    if(command==="audit-receipt"){console.log(JSON.stringify(await retractContextReceiptPage(owner,receipt,false)));return;}
    let retracted=0;
    for(;;){const result=await retractContextReceiptPage(owner,receipt,true);retracted+=result.retracted;
      if(!result.eligiblePage){console.log(JSON.stringify({...result,retracted}));return;}
      if(!result.retracted)throw new Error("No current attributed decision was withdrawn; audit before continuing");
    }
  }
  if(["pause","resume","pause-grants","resume-grants","pause-writes","resume-writes"].includes(command))await transaction(async tx=>{
    const paused=command.startsWith("pause");
    const keys=command.endsWith("-grants")?["v23_context_grants_disabled"]:command.endsWith("-writes")?["v23_context_writes_disabled"]:["v23_context_grants_disabled","v23_context_writes_disabled"];
    await tx.query(`INSERT INTO service_setting(key,value) SELECT key,to_jsonb($1::boolean) FROM unnest($2::text[]) key
      ON CONFLICT(key) DO UPDATE SET value=excluded.value`,[paused,keys]);
  });
  else if(command!=="audit")throw new Error("Use audit, pause/resume, pause-grants/resume-grants, pause-writes/resume-writes, audit-receipt or retract-receipt.");
  console.log(JSON.stringify(await inventory()));
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>pool.end());
