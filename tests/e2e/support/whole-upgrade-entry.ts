import {_electron,expect,type ElectronApplication,type Page} from "@playwright/test";
import {createRequire} from "node:module";
import {join,resolve} from "node:path";
import {mkdir,appendFile} from "node:fs/promises";
import {onePixElectronArgs} from "./onepix-electron-launch.js";
import {completedCurrentCreation,type EntryRecord} from "../../support/current-entry-response.js";
import {readJsonl} from "../fixtures/product-entry-jsonl.cjs";

/** Current form and real production entry. Only provider configuration and owned dialog fixture vary. */
export async function launchWholeUpgradeEntry(owned:string,origin:string,projectRoot?:string){
 const profile=join(owned,"profile"),ipc=join(owned,"ipc.jsonl");await mkdir(profile,{recursive:true});
 const application=await _electron.launch({args:onePixElectronArgs(profile,["--force-color-profile=srgb","--lang=en-US"]).map(value=>value.endsWith("onepix-home-electron-main.cjs")?resolve(projectRoot?"tests/e2e/fixtures/whole-upgrade-project-main.cjs":"tests/e2e/fixtures/product-entry-electron-main.cjs"):value),cwd:resolve("."),chromiumSandbox:true,executablePath:createRequire(import.meta.url)("electron") as string,env:{...process.env,ONEPIX_E2E_TEST_MODE:"1",ONEPIX_PRODUCT_ENTRY_IPC:ipc,...(projectRoot?{ONEPIX_WHOLE_UPGRADE_PROJECT:projectRoot}:{})},timeout:20000});
 application.process().stderr?.on("data",data=>void appendFile(join(owned,"app-stderr.log"),data));
 const page=await application.firstWindow();await page.waitForLoadState("domcontentloaded");await page.setViewportSize({width:1280,height:900});
 await expect.poll(()=>page.evaluate(async()=>{try{await window.onePix.health.get();return true;}catch{return false;}}),{timeout:20000}).toBe(true);
 await page.getByTestId("configuration-nav").getByRole("button",{name:/^(Settings|设置)$/u}).click();await page.locator(".language-preference__control").selectOption("en-US");
 await page.evaluate(async origin=>{const p=await window.onePix.providers.create({alias:"Whole upgrade local text",template_id:"ollama"});await window.onePix.providers.update({profile_id:p.profile_id,enabled:true,endpoint:{origin},model_ids:["entry-model"]});await window.onePix.providers.setDefault({capability:"text",model_id:"entry-model",profile_id:p.profile_id});},origin);
 const detail=(id:string)=>page.evaluate(id=>window.onePix.taskSession.get({schema_version:1,task_session_id:id}),id);
 const records=()=>readJsonl(ipc).trim().split("\n").filter(Boolean).map(line=>JSON.parse(line) as EntryRecord);
 const currentIds=()=>records().filter(row=>row.event==="request"&&row.channel==="task-session:create-agent").map(row=>row.request!.task_session_id!);
 const create=async(message:string,mode:"direct"|"interactive"="direct",openComposer=true)=>{
  const previous=new Set(currentIds());if(openComposer)await page.locator(".new-task-button").click();
  await page.locator('.new-agent-task-composer select:has(option[value="interactive"])').selectOption(mode);
  await page.locator("#new-agent-task-message").fill(message);await page.getByRole("button",{name:"Start",exact:true}).click();let id="";
  await expect.poll(()=>{id=completedCurrentCreation(records(),previous)??"";return id;},{timeout:300000}).not.toBe("");return id;
 };
 return {application,page,profile,ipc,detail,create,close:()=>application.close()};
}
export async function sendCurrentEntry(page:Page,message:string){await page.locator("#task-session-message").fill(message);await page.getByRole("button",{name:"Start",exact:true}).click();}
export async function closeWholeUpgradeEntry(entry:{application:ElectronApplication}|undefined){if(entry)await entry.application.close();}
