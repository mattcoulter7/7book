import assert from "node:assert/strict";
import {randomUUID,createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {pool} from "@7book/db";
import {beginContextReceipt,readContextReceipt} from "@7book/domain/account-context-import";
import {readContextSources} from "@7book/domain/context-source";
import {storagePath} from "@7book/storage";

async function main(){
  assert.ok(["/seven_v23_rollback_template","/seven_v23_rollback_latest"].includes(new URL(process.env.DATABASE_URL!).pathname));
  process.env.SEVEN_V21_CONTEXT="1";
  const evidence=JSON.parse(await readFile(".local/v23-ingestion-evidence/result.json","utf8"));
  const owner=evidence.owner;
  const first=await readContextReceipt(owner,evidence.first);
  assert.equal(first.state,"active");
  assert.ok((await readContextSources(owner,null)).length>=1);
  const before=(await pool.query("SELECT artifact FROM export_job WHERE id=$1 AND owner=$2 AND state='done'",[evidence.prior,owner])).rows[0];
  const frozen=createHash("sha256").update(await readFile(storagePath(before.artifact.key+"/book.pdf"))).digest("hex");
  assert.equal(frozen,evidence.frozen);
  const explicit=(await pool.query("SELECT count(*)::int AS n FROM photo_place_decision WHERE owner=$1 AND mode IN ('manual','clear')",[owner])).rows[0].n;
  const paused=(await pool.query("SELECT value='true'::jsonb AS paused FROM service_setting WHERE key='v23_context_grants_disabled'")).rows[0]?.paused;
  if(paused){
    await assert.rejects(beginContextReceipt(owner,{request:randomUUID(),files:1}),{code:"CONTEXT_UNAVAILABLE"});
  }else{
    const receipt=await beginContextReceipt(owner,{request:randomUUID(),files:1});assert.ok(receipt.receipt);
  }
  console.log(JSON.stringify({paused,owner,activeSourceReadable:true,explicitDecisions:explicit,frozen}));
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>pool.end());
