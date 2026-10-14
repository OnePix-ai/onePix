import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve, join } from "node:path";
import { _electron, expect, test } from "@playwright/test";
import { onePixElectronArgs } from "../e2e/support/onepix-electron-launch.js";
const root=resolve(".");

test("captures the existing task conversation before component integration",async({},info)=>{
 test.skip(process.env.ONEPIX_ORIGINAL_PROVENANCE_DIAGNOSTIC!=="1","Explicit before-integration visual diagnostic");
 test.setTimeout(120000);
 const packet=info.outputPath("captured-ui");
 const profile=info.outputPath("before-profile");await mkdir(profile,{recursive:true});
 const app=await _electron.launch({args:onePixElectronArgs(profile,["--force-color-profile=srgb","--lang=en-US"]).map(arg=>arg.endsWith("onepix-home-electron-main.cjs")?join(root,"tests/visual/fixtures/live-stage-electron-main.cjs"):arg),chromiumSandbox:true,cwd:root,executablePath:createRequire(import.meta.url)("electron") as string,env:{...process.env,ONEPIX_E2E_TEST_MODE:"1",ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES:"1",ONEPIX_AGENT_CREATION_FIXTURE:"1"},timeout:30000});
 try{
  const page=await app.firstWindow();await page.waitForLoadState("domcontentloaded");
  await expect.poll(()=>page.evaluate(async()=>{try{await window.onePix.health.get();return true;}catch{return false;}}),{timeout:30000}).toBe(true);
  const task=await page.evaluate(async()=>window.onePix.taskSession.createAgent({schema_version:1,task_session_id:`task_session_${"z".repeat(26)}`,idempotency_key:`task_session_operation_${"z".repeat(26)}`,display_title:"Live stage baseline",output_policy:"global",agent_composition:{schema_version:2,source_selections:{knowledge:[],skills:[]}}}));
  await page.reload();await page.getByText("Live stage baseline",{exact:true}).first().click();
  await expect(page.locator(".task-session-conversation")).toBeVisible();
  await mkdir(join(packet,"ui-before"),{recursive:true});
  await writeFile(join(packet,"ui-before/task.json"),JSON.stringify(task,null,2));
  for(const size of [{width:1280,height:900},{width:860,height:760}]){
   await app.evaluate(({BrowserWindow},value)=>BrowserWindow.getAllWindows()[0]!.setContentSize(value.width,value.height),size);
   await page.screenshot({path:join(packet,`ui-before/${size.width}x${size.height}.png`),fullPage:true});
   const geometry=await page.evaluate(()=>Object.fromEntries([".app-shell",".workspace-main",".task-session-conversation",".task-session-timeline",".task-session-composer",".agent-planning-actions"].map(selector=>{const element=document.querySelector(selector);return [selector,element?{x:element.getBoundingClientRect().x,y:element.getBoundingClientRect().y,width:element.getBoundingClientRect().width,height:element.getBoundingClientRect().height}:null];})));
   await writeFile(join(packet,`ui-before/${size.width}x${size.height}.json`),JSON.stringify(geometry,null,2));
  }
 }finally{await app.close();}
});
