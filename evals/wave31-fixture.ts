import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { copyFile, mkdir } from "node:fs/promises";
import type { BrowserContext } from "playwright";
import { transaction } from "../packages/db";
import { storagePath } from "../packages/storage";

export const origin = process.env.APP_ORIGIN!;
const dimensions = [[4032, 3024], [3024, 4032], [4032, 2268], [3200, 3200], [3600, 2700], [2600, 3900], [4032, 1320]];

export async function seed() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/wave31_ux", "Use the dedicated UX fixture database.");
  assert.ok(process.env.BETTER_AUTH_SECRET && process.env.STORAGE_ROOT && origin);
  const owner = randomUUID(), token = randomUUID();
  const folder = `wave31/${owner}`;
  await mkdir(storagePath(folder), { recursive: true });
  await Promise.all(dimensions.flatMap((_, index) => ["thumb", "preview"].map((purpose) => copyFile(
    `.local/wave31-fixtures/scene-${index + 1}-${purpose}.jpg`, storagePath(`${folder}/${index}-${purpose}.jpg`)))));
  const projects = Array.from({ length: 4 }, () => randomUUID());
  const [project, empty, one, sparse] = projects;
  const memories = Array.from({ length: 9 }, () => randomUUID());
  const assets = Array.from({ length: 526 }, () => randomUUID());
  const date = (offset: number) => new Date(Date.UTC(2025, 5, 1 - offset)).toISOString().slice(0, 10);
  await transaction(async (tx) => {
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded,timezone) VALUES ($1::uuid,'wave31-fixture',$1::text,'UX fixture',true,'Australia/Sydney')", [owner]);
    await tx.query('INSERT INTO "user" VALUES ($1,$2,$3,false,null,now(),now())', [owner, "UX fixture", owner + "@example.test"]);
    await tx.query(`INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES ($1,$2,$1,now()+interval '2 hours',now(),now())`, [owner, token]);
    await tx.query(`INSERT INTO project(id,owner,title,timezone) SELECT id,$1,title,'Australia/Sydney'
      FROM unnest($2::uuid[],$3::text[]) AS p(id,title)`, [owner, projects, ["Coast and country", "Empty book", "One photo", "Five dates"]]);
    // This fixture starts with an explicitly arranged book to exercise moves and undo in that order.
    await tx.query("UPDATE project SET memory_order=$2 WHERE id=$1", [project, { kind: "manual" }]);
    const data = assets.map((id, i) => {
      const image = i % dimensions.length;
      const [width, height] = dimensions[image];
      const group = i < 5 ? i : i < 7 ? 5 : i < 10 ? 6 : i < 20 ? 7 : i < 70 ? 8 : 9 + (i % 90);
      return { id, i, width, height, key: `${folder}/${image}`, day: i > 519 ? null : date(group) };
    });
    await tx.query(`INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,mime,state)
      SELECT id,$1,replace(id::text,'-',''),key || '-preview.jpg',1000,'Coast photo ' || i || '.jpg',width,height,'image/jpeg','ready'
      FROM jsonb_to_recordset($2::jsonb) AS a(id uuid,i int,key text,width int,height int)`, [owner, JSON.stringify(data)]);
    await tx.query(`INSERT INTO asset_derivative(asset,purpose,storage_key,width,height,checksum)
      SELECT id,purpose,key || '-' || purpose || '.jpg',width,height,id::text FROM jsonb_to_recordset($1::jsonb) AS a(id uuid,key text,width int,height int)
      CROSS JOIN (VALUES ('thumb'),('preview')) AS d(purpose)`, [JSON.stringify(data)]);
    await tx.query(`INSERT INTO asset_metadata(asset,extractor_version,raw,technical)
      SELECT id,2,CASE WHEN day IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('ExifIFD:DateTimeOriginal',replace(day,'-',':') || ' 12:00:00') END,'{}'
      FROM jsonb_to_recordset($1::jsonb) AS a(id uuid,day text)`, [JSON.stringify(data)]);
    for (const [book, photos] of [[project, assets.slice(0, 523)], [one, assets.slice(0, 1)], [sparse, assets.slice(0, 5)]] as const) {
      await tx.query(`INSERT INTO project_asset(project,owner,asset,imported_at) SELECT $1,$2,id,timestamp '2025-01-01'+idx*interval '1 second'
        FROM unnest($3::uuid[]) WITH ORDINALITY a(id,idx)`, [book, owner, photos]);
    }
    for (const [i, memory] of memories.entries()) {
      const title = ["Sunrise by the water", "Walk through the dunes", "A slow afternoon along the coast with everyone we love", "The lookout"][i] ?? `Coast walk ${i + 1}`;
      await tx.query(`INSERT INTO memory(id,project,position,title,description,start_date,location,accent,protected,selection_accepted,automatic_picks)
        VALUES ($1,$2,$3,$4,'The sun rose above the dunes while we walked down to the water.',$5,'Mornington Peninsula',$6,true,$7,NOT $7)`,
      [memory, project, i + 1, title, date(i), i % 4, i < 3]);
      const ids = i === 0 ? assets.slice(6, 24) : i === 1 ? assets.slice(24, 35)
        : i === memories.length - 1 ? [] : assets.slice(35 + (i - 2) * 3, 38 + (i - 2) * 3);
      await tx.query(`INSERT INTO memory_asset(memory,project,asset,provenance,stack) SELECT $1,$2,id,'confirmed',id
        FROM unnest($3::uuid[]) AS a(id)`, [memory, project, ids]);
      if (i < 3) {
        await tx.query(`INSERT INTO selection_item(memory,asset,stack,position,pinned) SELECT $1,id,id,idx,idx=1
          FROM unnest($2::uuid[]) WITH ORDINALITY a(id,idx)`, [memory, ids.slice(0, i === 0 ? 4 : i === 1 ? 7 : 1)]);
        await tx.query("UPDATE memory SET hero=$2 WHERE id=$1", [memory, ids[0]]);
      }
    }
    await tx.query(`INSERT INTO processing_task(kind,input_key,payload,state) VALUES ('vision',$1,jsonb_build_object('asset',$1::text),'blocked')`, [assets[0]]);
  });
  return { token, project, empty, one, sparse, memories, assets };
}

export async function authenticate(context: BrowserContext, token: string) {
  const signature = createHmac("sha256", process.env.BETTER_AUTH_SECRET!).update(token).digest("base64");
  await context.addCookies([{ name: "better-auth.session_token", value: encodeURIComponent(token + "." + signature), url: origin }]);
}
