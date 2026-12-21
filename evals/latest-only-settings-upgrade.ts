import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { pool, transaction } from "@7book/db";

async function main() {
  const name=new URL(process.env.DATABASE_URL!).pathname;
  assert.ok(["/seven_programme_settings_upgrade","/seven_programme_settings_collision"].includes(name));
  const collision=name.endsWith("collision");
  const evidence=`.local/latest-only-settings-${collision?"collision":"upgrade"}.json`;
  const mode=process.argv[2];
  if(mode==="seed") {
    const enrolled=randomUUID(),consented=randomUUID(),declined=randomUUID();
    const old:Record<string,unknown>={
      v2_enabled_owners:{[enrolled]:true,[declined]:false},v2_new_books_disabled:true,v2_automatic_disabled:true,
      v2_vision_owners:{[consented]:true,[declined]:false},v21_calendar_file_only:true,v21_context_writes_disabled:true,
      v23_context_grants_disabled:true,v23_context_writes_disabled:false,
    };
    const current:Record<string,unknown>={place_automatic_disabled:false,context_grants_disabled:false,context_writes_disabled:false,
      owner_invitation_issued:true,...(collision?{place_vision_consented_owners:{[consented]:false}}:{})};
    await transaction(async tx=>{
      assert.equal((await tx.query("SELECT 1 FROM schema_migration WHERE name LIKE '097_%'")).rowCount,0);
      for(const [key,value] of Object.entries({...old,...current})) await tx.query(`INSERT INTO service_setting(key,value) VALUES($1,$2::jsonb)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value`,[key,JSON.stringify(value)]);
    });
    await writeFile(evidence,JSON.stringify({old,current,enrolled,consented,declined}));
  } else {
    const {old,current,enrolled,consented,declined}=JSON.parse(await readFile(evidence,"utf8"));
    const {rows:archive}=await pool.query<{key:string;value:unknown;archived_at:Date}>("SELECT key,value,archived_at FROM historical_service_setting WHERE key=ANY($1::text[])",[Object.keys(old)]);
    assert.equal(archive.length,Object.keys(old).length);
    assert.deepEqual(Object.fromEntries(archive.map(({key,value})=>[key,value])),old);
    assert.ok(archive.every(({archived_at})=>archived_at instanceof Date));
    assert.equal((await pool.query("SELECT 1 FROM service_setting WHERE key=ANY($1::text[])",[Object.keys(old)])).rowCount,0);
    const {rows}=await pool.query<{key:string;value:unknown}>("SELECT key,value FROM service_setting WHERE key=ANY($1::text[])",[
      ["place_automatic_disabled","context_grants_disabled","context_writes_disabled","owner_invitation_issued","place_vision_consented_owners"]]);
    assert.deepEqual(Object.fromEntries(rows.map(({key,value})=>[key,value])),{
      place_automatic_disabled:true,context_grants_disabled:true,context_writes_disabled:true,owner_invitation_issued:current.owner_invitation_issued,
      place_vision_consented_owners:collision?{[consented]:false}:{[consented]:true,[declined]:false},
    });
    const consent=rows.find(({key})=>key==="place_vision_consented_owners")?.value as Record<string,boolean>;
    assert.equal(consent[enrolled],undefined);
    console.log(`Historical configuration preserved, old active keys absent, operational pauses retained, no consent added${collision?", explicit current consent preserved":""}.`);
  }
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>pool.end());
