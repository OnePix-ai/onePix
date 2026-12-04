import {_electron,expect,type ElectronApplication,type Page} from "@playwright/test";
import {createRequire} from "node:module";
import {join,resolve} from "node:path";
import {mkdir,appendFile} from "node:fs/promises";
import {onePixElectronArgs} from "./onepix-electron-launch.js";
import {completedCurrentCreation,type EntryRecord} from "../../support/current-entry-response.js";
import {readJsonl} from "../fixtures/product-entry-jsonl.cjs";
import {configureEntryTextProvider} from "./entry-text-provider.js";

/** Current form and real production entry. Only provider configuration and owned dialog fixture vary. */
export async function launchWholeUpgradeEntry(owned:string,origin:string,projectRoot?:string){
 const profile=join(owned,"profile"),ipc=join(owned,"ipc.jsonl");await mkdir(profile,{recursive:true});
 const application=await _electron.launch({args:onePixElectronArgs(profile,["--force-color-profile=srgb","--lang=en-US"]).map(value=>value.endsWith("onepix-home-electron-main.cjs")?resolve(projectRoot?"tests/e2e/fixtures/whole-upgrade-project-main.cjs":"tests/e2e/fixtures/product-entry-electron-main.cjs"):value),cwd:resolve("."),chromiumSandbox:true,executablePath:createRequire(import.meta.url)("electron") as string,env:{...process.env,ONEPIX_E2E_TEST_MODE:"1",ONEPIX_PRODUCT_ENTRY_IPC:ipc,...(projectRoot?{ONEPIX_WHOLE_UPGRADE_PROJECT:projectRoot}:{})},timeout:20000});
 let page:Page;
 try{
  application.process().stderr?.on("data",data=>void appendFile(join(owned,"app-stderr.log"),data));
  // This includes Main setup before its Utility readiness watchdog begins.
  page=await application.firstWindow({timeout:90_000});
  await page.waitForLoadState("domcontentloaded");await page.setViewportSize({width:1280,height:900});
  await expect.poll(()=>page.evaluate(async()=>{try{await window.onePix.health.get();return true;}catch{return false;}}),{timeout:20000}).toBe(true);
  await page.getByTestId("configuration-nav").getByRole("button",{name:/^(Settings|设置)$/u}).click();await page.getByRole("combobox", { name: /^(?:Interface language|界面语言)$/u }).selectOption("en-US");
  await page.evaluate(configureEntryTextProvider,{alias:"Whole upgrade local text",origin});
 }catch(error){
  await application.close().catch(()=>undefined);
  throw error;
 }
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
