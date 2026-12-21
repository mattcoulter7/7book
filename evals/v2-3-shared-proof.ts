import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {chromium} from "playwright";
import {pool,transaction} from "@7book/db";
import {editSharing} from "@7book/domain/sharing";
import {authenticate,origin} from "./wave31-fixture";

async function main(){
  assert.equal(new URL(process.env.DATABASE_URL!).pathname,"/seven_v23_e2e");
  const {owner,coast:project}=JSON.parse(await readFile(".local/v23-ingestion-evidence/result.json","utf8"));
  const viewer=randomUUID(),token=randomUUID(),email=viewer+"@example.test",folder=".local/v23-ui-evidence/shared-proof",results=[];
  await mkdir(folder,{recursive:true});
  await transaction(async tx=>{
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded,verified_email) VALUES($1::uuid,'v23-shared-proof',$1::uuid::text,'Shared fixture',true,$2)",[viewer,email]);
    await tx.query('INSERT INTO "user" VALUES($1,$2,$3,true,null,now(),now())',[viewer,"Shared fixture",email]);
    await tx.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES($1,$2,$3,now()+interval \'2 hours\',now(),now())',[randomUUID(),token,viewer]);
  });
  const browser=await chromium.launch();
  await editSharing(owner,project,{op:"grant",email,viewer,role:"edit"});
  try{
    for(const role of ["edit","view"] as const){
      await editSharing(owner,project,{op:"role",viewer,role});
      for(const viewport of [{width:1440,height:900},{width:390,height:844}]){
        const path=`${folder}/${viewport.width}`;await mkdir(path,{recursive:true});
        const context=await browser.newContext({baseURL:origin,viewport,hasTouch:viewport.width===390,reducedMotion:"reduce"});
        await authenticate(context,token);await context.tracing.start({screenshots:true,snapshots:true,sources:false});
        const page=await context.newPage();const errors:string[]=[];
        page.on("pageerror",error=>errors.push(error.message));
        page.on("console",message=>{if(message.type()==="error"&&/hydration|in HTML|cannot be a child/i.test(message.text()))errors.push(message.text());});
        await page.goto(`/projects/${project}?view=book`);await page.getByText(`Shared with you · Can ${role}`,{exact:true}).waitFor();
        await page.evaluate(async()=>{
          await document.fonts.ready;
          const images=[...document.querySelectorAll<SVGImageElement>(".book-leaf svg image")];
          if(!images.length)throw new Error("Shared proof has no image");
          for(const element of images){const photo=new Image();photo.src=element.getAttribute("href")!;await photo.decode();}
          await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
        });
        await page.screenshot({path:`${path}/${role}.png`});
        const links=page.locator(".workspace-content a.back-link");
        const artwork=await page.locator(".book-spread").boundingBox();
        assert.ok(artwork&&artwork.y<=(viewport.width===390?340:300),"Shared proof must remain the dominant first-viewport object");
        await page.addScriptTag({path:".local/wave31-axe/package/axe.min.js"});
        const axe=await page.evaluate(async()=> (await (window as any).axe.run()).violations.map((item:any)=>item.id));
        results.push({role,viewport,errors,backLinks:await links.count(),artworkTop:artwork.y,axe});
        await context.tracing.stop({path:`${path}/${role}.zip`});await context.close();
        assert.deepEqual(errors,[],`${role} at ${viewport.width}`);
        assert.deepEqual(axe,[],`${role} accessibility at ${viewport.width}`);
        assert.equal(results.at(-1)!.backLinks,1,"A shared book must expose a single direct Back to My books action");
      }
    }
  }finally{await editSharing(owner,project,{op:"revoke",viewer});await browser.close();await writeFile(`${folder}/results.json`,JSON.stringify(results,null,2));}
  console.log(JSON.stringify({sharedProofCases:results.length}));
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>pool.end());
