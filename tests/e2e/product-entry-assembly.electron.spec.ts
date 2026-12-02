import {readJsonl} from "./fixtures/product-entry-jsonl.cjs";
import {randomUUID} from "node:crypto";
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {createRequire} from "node:module";
import {join,resolve} from "node:path";
import {_electron,expect,test,type ElectronApplication} from "@playwright/test";
import {onePixElectronArgs} from "./support/onepix-electron-launch.js";
import {listenProductEntryPipelineModel} from "./fixtures/product-entry-pipeline-model.js";
const root=resolve("."),electron=createRequire(import.meta.url)("electron") as string;
test("compares ordinary conversation under standard and complete grants",async({},info)=>{
 test.skip(process.env.ONEPIX_ORIGINAL_PROVENANCE_DIAGNOSTIC!=="1","Explicit assembly diagnostic, not current functional acceptance");
 test.setTimeout(105000);
 const owned=info.outputPath(`original-${randomUUID()}`),profile=join(owned,"profile"),ipc=join(owned,"ipc.jsonl");await mkdir(profile,{recursive:true});
 const model=await listenProductEntryPipelineModel(join(owned,"model.jsonl"));let app:ElectronApplication|undefined;
 try{
  app=await _electron.launch({args:onePixElectronArgs(profile,["--force-color-profile=srgb","--lang=en-US"]).map(value=>value.endsWith("onepix-home-electron-main.cjs")?join(root,"tests/e2e/fixtures/product-entry-electron-main.cjs"):value),chromiumSandbox:true,cwd:root,executablePath:electron,env:{...process.env,ONEPIX_E2E_TEST_MODE:"1",ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES:"1",ONEPIX_PRODUCT_ENTRY_IPC:ipc,ONEPIX_PRODUCT_ENTRY_ASSEMBLY_DIAGNOSTIC:"1",ONEPIX_PRODUCT_ENTRY_MEDIA_ORIGIN:model.origin},timeout:20000});
  const page=await app.firstWindow({ timeout: 60_000 });await page.waitForLoadState("domcontentloaded");
  await expect.poll(()=>page.evaluate(async()=>{try{await window.onePix.health.get();return true;}catch{return false;}}),{timeout:20000}).toBe(true);
  const result=await page.evaluate(async origin=>{
   const p=await window.onePix.providers.create({alias:"Entry pipeline text",template_id:"ollama"});await window.onePix.providers.update({profile_id:p.profile_id,enabled:true,endpoint:{origin},model_ids:["entry-model"]});await window.onePix.providers.setDefault({capability:"text",model_id:"entry-model",profile_id:p.profile_id});
   const image=await window.onePix.providers.create({alias:"Owned controlled image",template_id:"openai-image"});await window.onePix.providers.setCredential(image.profile_id,{kind:"bearer",secret:"controlled-local-fixture-only"});await window.onePix.providers.update({profile_id:image.profile_id,enabled:true});
   const results=[];
   for(const capabilities of [["standard"],["standard","asset-based","digital-human","image-to-video","action-transfer","audio-transcription","creation.compose"]] as const){
    const hex=()=>crypto.randomUUID().replaceAll("-","").slice(0,26),id=`task_session_${hex()}`,created=await window.onePix.taskSession.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${hex()}`,display_title:"新任务",output_policy:"global",agent_composition:{schema_version:2,source_selections:{knowledge:[],skills:[]}},creation_authorization:{schema_version:1,execution_policy:{mode:"plan_review"},capabilities:[...capabilities],budget:{max_calls:8,cost_policy:{kind:"unknown_allowed"}}}});
    results.push({capabilities,result:await window.onePix.taskSession.send({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${hex()}`,expected_revision:created.revision,message:"Create a short silent portrait 1080 by 1920 onePix brand video with one scene and no narration. Show the original brand icon and a source-checking next step. I will review the exact plan before generation."})});
   }
   return results;
  },model.origin);
  const log=join(profile,"home/.onepix/cache/product-entry-assembly-diagnostic.jsonl");
  const records=(await readFile(log,"utf8")).trim().split("\n").map(line=>JSON.parse(line));
  await writeFile(join(owned,"diagnostic-result.json"),JSON.stringify({scope:"Diagnostic localization only, not product acceptance or reproduction of the closed 05 callback",result,records,modelCalls:model.calls,firstFailedStage:records.find(row=>row.status==="failed")},null,2));
  for(const item of result)expect(item.result.conversation.some(event=>event.payload.type==="assistant.reply")).toBe(true);
  expect(records.some(row=>row.status==="failed")).toBe(false);expect(model.calls.filter(call=>call.operation==="OPENAI_IMAGE_GENERATE")).toHaveLength(0);
 }finally{await app?.close();await model.close();}
});

test("diagnoses the original rendered form through its first plan review",async({},info)=>{
 test.skip(process.env.ONEPIX_ORIGINAL_PROVENANCE_DIAGNOSTIC!=="1","Explicit assembly diagnostic, not current functional acceptance");
 test.setTimeout(105000);
 const owned=info.outputPath(`original-${randomUUID()}`),profile=join(owned,"profile"),ipc=join(owned,"ipc.jsonl");await mkdir(profile,{recursive:true});
 const model=await listenProductEntryPipelineModel(join(owned,"model.jsonl"));let app:ElectronApplication|undefined;
 try{
  app=await _electron.launch({args:onePixElectronArgs(profile,["--force-color-profile=srgb","--lang=en-US"]).map(value=>value.endsWith("onepix-home-electron-main.cjs")?join(root,"tests/e2e/fixtures/product-entry-electron-main.cjs"):value),chromiumSandbox:true,cwd:root,executablePath:electron,env:{...process.env,ONEPIX_E2E_TEST_MODE:"1",ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES:"1",ONEPIX_PRODUCT_ENTRY_IPC:ipc,ONEPIX_PRODUCT_ENTRY_ASSEMBLY_DIAGNOSTIC:"1",ONEPIX_PRODUCT_ENTRY_MEDIA_ORIGIN:model.origin},timeout:20000});
  const page=await app.firstWindow({ timeout: 60_000 });await page.waitForLoadState("domcontentloaded");
  await expect.poll(()=>page.evaluate(async()=>{try{await window.onePix.health.get();return true;}catch{return false;}}),{timeout:20000}).toBe(true);
  await page.getByTestId("configuration-nav").getByRole("button",{name:/^(Settings|设置)$/u}).click();await page.getByRole("combobox", { name: /^(?:Interface language|界面语言)$/u }).selectOption("en-US");
  await page.evaluate(async origin=>{
   const p=await window.onePix.providers.create({alias:"Entry pipeline text",template_id:"ollama"});await window.onePix.providers.update({profile_id:p.profile_id,enabled:true,endpoint:{origin},model_ids:["entry-model"]});await window.onePix.providers.setDefault({capability:"text",model_id:"entry-model",profile_id:p.profile_id});
   const image=await window.onePix.providers.create({alias:"Owned controlled image",template_id:"openai-image"});await window.onePix.providers.setCredential(image.profile_id,{kind:"bearer",secret:"controlled-local-fixture-only"});await window.onePix.providers.update({profile_id:image.profile_id,enabled:true});
  },model.origin);
  await page.locator(".new-task-button").click();await page.locator("#new-agent-task-message").fill("Create a short silent portrait 1080 by 1920 onePix brand video with one scene and no narration. Show the original brand icon and a source-checking next step. I will review the exact plan before generation.");
  await page.getByRole("button",{name:"Start",exact:true}).click();
  await page.getByRole("button",{name:"View Plan review",exact:true}).click({timeout:60000});await expect(page.getByRole("heading",{name:"Plan review",exact:true})).toBeVisible();
  const rows=readJsonl(ipc).trim().split("\n").map(line=>JSON.parse(line));
  const records=(await readFile(join(profile,"home/.onepix/cache/product-entry-assembly-diagnostic.jsonl"),"utf8")).trim().split("\n").map(line=>JSON.parse(line));
  await writeFile(join(owned,"diagnostic-result.json"),JSON.stringify({scope:"Rendered form to first plan only, no approval or media",records,modelCalls:model.calls,send:rows.filter(row=>row.channel==="task-session:send"),firstFailedStage:records.find(row=>row.status==="failed")},null,2));
  // The current native workflow saves its shot draft before declaring the exact plan ready.
  expect(records.some(row=>row.status==="failed")).toBe(false);expect(model.calls.map(call=>call.operation)).toEqual(["PLAN_DRAFT","PLAN_CONVERSATION","EXACT_PLAN"]);
  expect(rows.filter(row=>row.event==="request"&&row.channel==="task-session:approve")).toHaveLength(0);
 }finally{await app?.close();await model.close();}
});
